import type { SearchRequest, SearchResponse, SearchResult } from "@curate-ai/shared";
import { all, type DB } from "./db.js";
import type { Env } from "./env.js";
import { toFtsQuery } from "./fts.js";
import { rrfFuse } from "./hybrid.js";
import { embed, vectorSearch, type VectorHit } from "./vectors.js";

const SNIPPET_CHARS = 280;
const POOL = 50;
/**
 * Below this a "closest" passage is just the least unrelated one. Measured on the seed corpus with bge-small:
 * nonsense and off-topic queries top out near 0.55, on-topic ones start around 0.63.
 */
export const VECTOR_MIN = 0.56;
const clip = (t: string): string => (t.length <= SNIPPET_CHARS ? t : `${t.slice(0, SNIPPET_CHARS - 1).trimEnd()}…`);

const keywordSearch = async (db: DB, q: string, viewer: string | null): Promise<Array<{ documentId: string; score: number }>> => {
  const match = toFtsQuery(q);
  if (!match) return [];
  return all(
    db,
    `SELECT d.id AS documentId, -bm25(documents_fts) AS score FROM documents_fts JOIN documents d ON d.rowid = documents_fts.rowid
     WHERE documents_fts MATCH ? AND (d.owner_id IS NULL OR d.owner_id = ?) ORDER BY score DESC LIMIT ?`,
    match, viewer, POOL,
  );
};

interface DocRow {
  id: string; title: string; url: string | null; source: string; source_type: SearchResult["sourceType"];
  summary: string | null; content: string; tags: string; published_at: string | null;
}

/** Keyword and meaning search, fused. If the vector side is unavailable, keyword results still come back. */
export async function search(env: Env, req: SearchRequest, viewer: string | null): Promise<SearchResponse> {
  const t0 = Date.now();
  const wanted = req.mode ?? (req.hybrid ? "hybrid" : "bm25");
  // There are no LLM stages here: their modes mean plain hybrid.
  const mode = wanted === "bm25" || wanted === "vector" ? wanted : "hybrid";
  const [keyword, vector] = await Promise.all([
    mode === "vector" ? [] : keywordSearch(env.DB, req.q, viewer),
    mode === "bm25"
      ? []
      : embed(env, [req.q])
          .then(([v]) => vectorSearch(env, v!, viewer))
          .catch((e): VectorHit[] => {
            console.error("vector search unavailable", e);
            return [];
          }),
  ]);
  const best = new Map<string, VectorHit>();
  for (const h of vector) if (h.score >= VECTOR_MIN && !best.has(h.documentId)) best.set(h.documentId, h);
  const bm25 = new Map(keyword.map((h) => [h.documentId, h.score]));
  const ranked = [...rrfFuse([keyword.map((h) => ({ id: h.documentId })), [...best.keys()].map((id) => ({ id }))])].sort((a, b) => b[1] - a[1]);

  // Visibility is checked again here, so a stale vector can never expose a document.
  const docs = new Map(
    (
      await all<DocRow>(
        env.DB,
        `SELECT id, title, url, source, source_type, summary, content, tags, published_at FROM documents
         WHERE id IN (SELECT value FROM json_each(?)) AND (owner_id IS NULL OR owner_id = ?)`,
        JSON.stringify(ranked.map(([id]) => id)), viewer,
      )
    ).map((d) => [d.id, d]),
  );
  const filtered = ranked.filter(([id]) => {
    const d = docs.get(id);
    if (!d || (req.sourceType && d.source_type !== req.sourceType)) return false;
    if (req.from && d.published_at && d.published_at < req.from) return false;
    return !(req.to && d.published_at && d.published_at > req.to);
  });
  const selected = filtered.slice(0, req.limit);
  const chunks = new Map(
    (
      await all<{ id: number; content: string }>(
        env.DB,
        "SELECT id, content FROM document_chunks WHERE id IN (SELECT value FROM json_each(?))",
        JSON.stringify(selected.flatMap(([id]) => best.get(id)?.chunkId ?? [])),
      )
    ).map((c) => [c.id, c.content]),
  );

  const results = selected.map(([id, rrf]): SearchResult => {
    const d = docs.get(id)!;
    const hit = best.get(id);
    const chunk = hit ? chunks.get(hit.chunkId) : undefined;
    const snippet = clip(chunk ?? d.summary ?? d.content);
    return {
      documentId: id,
      ...(chunk ? { chunkId: hit!.chunkId } : {}),
      title: d.title, url: d.url, source: d.source, sourceType: d.source_type,
      ...(req.includeSnippet && snippet ? { snippet } : {}),
      score: {
        rrf,
        ...(bm25.has(id) ? { bm25: bm25.get(id)! } : {}),
        ...(hit ? { vector: hit.score } : {}),
        from: [...(bm25.has(id) ? ["bm25" as const] : []), ...(hit ? ["vector" as const] : [])],
      },
      tags: JSON.parse(d.tags) as string[],
      publishedAt: d.published_at,
    };
  });
  return {
    query: req.q,
    results,
    meta: { tookMs: Date.now() - t0, candidates: filtered.length, from: { bm25: keyword.length, vector: vector.length }, mode, reranked: false, expanded: false },
  };
}
