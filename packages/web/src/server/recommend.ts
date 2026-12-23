import { all, get, type DB } from "./db.js";
import type { Env } from "./env.js";
import { cosine, documentVectors, embed, nearest, vectorSearch, weightedMean } from "./vectors.js";

/**
 * Similarity thresholds for bge-small-en-v1.5 with cls pooling, measured with scripts/thresholds.mts on
 * 54 OpenAlex papers in six fields (2026-12-23). Its scores sit high even for unrelated text:
 *   same-field pairs   p5 0.76, median 0.83, p95 0.90
 *   cross-field pairs  median 0.60, p95 0.73, p98 0.76, max 0.80
 * Neighbouring sub-fields will score closer together, so re-measure when real libraries exist.
 */
export const RELATED_MIN = 0.78;
export const FAMILIAR_MIN = 0.83;
export const NEW_MAX = 0.73;
export const RECOMMEND_MIN = 0.73;
export const BECAUSE_MIN = 0.7;
export const TAG_MIN = 0.75;
export const MIN_LIBRARY = 3;
const HALF_LIFE_DAYS = 60;
const DAY = 86_400_000;
const POOL_CAP = 5000;

export interface Because { documentId: string; title: string }

const titleOf = async (db: DB, id: string): Promise<string> => (await get<{ title: string }>(db, "SELECT title FROM documents WHERE id = ?", id))?.title ?? "";
const because = (db: DB, hits: Array<{ id: string }>): Promise<Because[]> =>
  Promise.all(hits.map(async (n) => ({ documentId: n.id, title: await titleOf(db, n.id) })));

interface LibRow { document_id: string; status: "unread" | "reading" | "finished"; saved_at: string; last_read_at: string | null; link_only: number; highlights: number }

const libraryRows = (db: DB, userId: string): Promise<LibRow[]> =>
  all(
    db,
      `SELECT li.document_id, li.status, li.saved_at, li.last_read_at,
         json_extract(d.metadata, '$.linkOnly') IS 1 AS link_only,
         (SELECT COUNT(*) FROM annotations a WHERE a.user_id = li.user_id AND a.document_id = li.document_id AND a.kind = 'highlight') AS highlights
       FROM library_items li JOIN documents d ON d.id = li.document_id WHERE li.user_id = ?`,
    userId,
  );

/** Papers close in meaning to this one, among public documents and the viewer's own. Never anyone else's. */
export async function related(env: Env, userId: string | null, documentId: string, k = 5) {
  const db = env.DB;
  const target = (await documentVectors(db, [documentId])).get(documentId);
  if (!target) return [];
  const hits = await vectorSearch(env, Array.from(target), userId);
  const visible = await all<{ id: string; title: string; source: string; published_at: string | null }>(
    db,
    "SELECT id, title, source, published_at FROM documents WHERE id IN (SELECT value FROM json_each(?)) AND (owner_id IS NULL OR owner_id = ?)",
    JSON.stringify([...new Set(hits.map((h) => h.documentId))]), userId,
  );
  const docs = new Map(visible.map((d) => [d.id, d]));
  const pool = await documentVectors(db, [...docs.keys()]);
  return nearest(target, pool, k, RELATED_MIN, documentId).map(({ id }) => {
    const d = docs.get(id)!;
    const year = d.published_at ? Number(d.published_at.slice(0, 4)) : NaN;
    return { documentId: id, title: d.title, source: d.source, year: Number.isFinite(year) ? year : null, because: [] as Because[] };
  });
}

/**
 * The next unread library item that best matches what the viewer has been reading. Finished or
 * highlighted papers weigh most, started ones less, saved-only least; weights halve every 60 days.
 * Returns null with a short library or when nothing is close enough, and always says why.
 */
export async function readNext(db: DB, userId: string, now = Date.now()): Promise<{ documentId: string; title: string; because: Because[] } | null> {
  const lib = await libraryRows(db, userId);
  if (lib.length < MIN_LIBRARY) return null;
  const vecs = await documentVectors(db, lib.map((l) => l.document_id));
  const weight = (l: LibRow): number => {
    const base = l.status === "finished" || l.highlights > 0 ? 1 : l.status === "reading" ? 0.6 : 0.3;
    const ageDays = (now - Date.parse(l.last_read_at ?? l.saved_at)) / DAY;
    return base * Math.pow(0.5, Math.max(0, ageDays) / HALF_LIFE_DAYS);
  };
  const interest = weightedMean(lib.flatMap((l) => (vecs.has(l.document_id) ? [{ vector: vecs.get(l.document_id)!, weight: weight(l) }] : [])));
  if (!interest) return null;

  let best: { l: LibRow; score: number; sim: number } | null = null;
  for (const l of lib) {
    const v = vecs.get(l.document_id);
    if (l.status !== "unread" || l.link_only || !v) continue;
    const sim = cosine(interest, v);
    if (sim < RECOMMEND_MIN) continue;
    // A small boost for what was saved recently.
    const score = sim + 0.05 * Math.pow(0.5, Math.max(0, (now - Date.parse(l.saved_at)) / DAY) / 30);
    if (!best || score > best.score) best = { l, score, sim };
  }
  if (!best) return null;
  const target = vecs.get(best.l.document_id)!;
  const sources = new Map([...vecs].filter(([id]) => lib.find((l) => l.document_id === id && l.status !== "unread")));
  const why = await because(db, nearest(target, sources, 3, BECAUSE_MIN, best.l.document_id));
  if (why.length === 0) return null; // no explanation, no recommendation
  return { documentId: best.l.document_id, title: await titleOf(db, best.l.document_id), because: why };
}

/** Tags worth adding: those used by at least two of the viewer's most similar tagged documents. */
export async function suggestTags(db: DB, userId: string, documentId: string): Promise<Array<{ name: string; votes: number }>> {
  const tags = await all<{ id: string; name: string }>(
    db,
    "SELECT g.target_id AS id, t.name FROM tags t JOIN taggings g ON g.tag_id = t.id WHERE t.user_id = ? AND g.target_type = 'document'",
    userId,
  );
  const byDoc = new Map<string, string[]>();
  for (const t of tags) (byDoc.get(t.id) ?? byDoc.set(t.id, []).get(t.id)!).push(t.name);
  const vecs = await documentVectors(db, [...byDoc.keys(), documentId]);
  const target = vecs.get(documentId);
  if (!target) return [];
  const have = new Set((byDoc.get(documentId) ?? []).map((n) => n.toLowerCase()));
  const votes = new Map<string, { name: string; votes: number }>();
  for (const n of nearest(target, vecs, 10, TAG_MIN, documentId)) {
    for (const name of byDoc.get(n.id) ?? []) {
      if (have.has(name.toLowerCase())) continue;
      const cur = votes.get(name.toLowerCase());
      if (cur) cur.votes++;
      else votes.set(name.toLowerCase(), { name, votes: 1 });
    }
  }
  return [...votes.values()].filter((v) => v.votes >= 2).sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name)).slice(0, 8);
}

/** For search results: "familiar" when very close to something in the library, "new" when far from all of it. */
export async function noveltyFor(db: DB, userId: string, resultIds: string[]): Promise<Map<string, { kind: "familiar" | "new"; because: Because[] }>> {
  const out = new Map<string, { kind: "familiar" | "new"; because: Because[] }>();
  const lib = await libraryRows(db, userId);
  if (lib.length < MIN_LIBRARY) return out;
  const libVecs = await documentVectors(db, lib.map((l) => l.document_id));
  if (libVecs.size < MIN_LIBRARY) return out;
  for (const [id, v] of await documentVectors(db, resultIds)) {
    const near = nearest(v, libVecs, 2, -1, id);
    const top = near[0];
    if (!top) continue;
    if (top.score >= FAMILIAR_MIN) out.set(id, { kind: "familiar", because: await because(db, near.filter((n) => n.score >= FAMILIAR_MIN - 0.05)) });
    else if (top.score <= NEW_MAX) out.set(id, { kind: "new", because: [] });
  }
  return out;
}
