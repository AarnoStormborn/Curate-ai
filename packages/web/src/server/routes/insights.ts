import { Hono } from "hono";
import { IngestRequest, SearchRequest } from "@curate-ai/shared";
import { searchAnnotations } from "../annotations.js";
import { all, get } from "../db.js";
import { getDocument } from "../documents.js";
import type { App } from "../env.js";
import { EDGE_KINDS, buildGraph, type EdgeKind } from "../graph.js";
import { body, requireUser, userId } from "../http.js";
import { queueFeeds, queueUnindexed, seed } from "../ingest.js";
import { noveltyFor, readNext, related, suggestTags } from "../recommend.js";
import { search } from "../search.js";
import { EMBEDDING_DIM, EMBEDDING_MODEL } from "../vectors.js";

const missing = { error: "not_found" } as const;

/** Search, the reading graph and suggestions. Everything here is similarity; nothing generates text. */
export const insights = new Hono<App>()
  .get("/search", async (c) => {
    const q = c.req.query();
    const viewer = c.get("user")?.id ?? null;
    // Your own notes and highlights. Private: only the signed-in author's.
    if (q.scope === "notes") {
      if (!viewer) return c.json({ error: "unauthorized" }, 401);
      const text = (q.q ?? "").trim().slice(0, 500);
      if (!text) return c.json({ error: "validation_error", details: { q: ["Required"] } }, 400);
      const hits = await searchAnnotations(c.env.DB, viewer, { q: text, limit: Math.min(Number(q.limit) || 20, 50), offset: 0 });
      return c.json({
        results: hits.map((h) => ({
          annotationId: h.id,
          documentId: h.documentId,
          title: h.documentTitle,
          page: h.anchor && h.anchor.type === "pdf" ? h.anchor.page : null,
          ...(h.anchor?.quote ? { quote: h.anchor.quote } : {}),
          text: h.bodyMd || h.anchor?.quote || "",
        })),
      });
    }
    const parsed = SearchRequest.safeParse({
      q: q.q,
      limit: q.limit === undefined ? undefined : Number(q.limit),
      hybrid: q.hybrid === undefined ? undefined : q.hybrid !== "false",
      mode: q.mode,
      sourceType: q.sourceType,
      from: q.from,
      to: q.to,
      includeSnippet: q.includeSnippet === undefined ? undefined : q.includeSnippet !== "false",
    });
    if (!parsed.success) return c.json({ error: "validation_error", details: parsed.error.flatten() }, 400);
    const response = await search(c.env, parsed.data, viewer);
    if (!viewer || !response.results.length) return c.json(response);
    const novelty = await noveltyFor(c.env.DB, viewer, response.results.map((r) => r.documentId));
    return c.json({ ...response, results: response.results.map((r) => (novelty.has(r.documentId) ? { ...r, novelty: novelty.get(r.documentId)! } : r)) });
  })
  // Counts cover the public corpus only.
  .get("/stats", async (c) => {
    const db = c.env.DB;
    const sources = await all<{ source_type: string; n: number }>(db, "SELECT source_type, COUNT(*) AS n FROM documents WHERE owner_id IS NULL GROUP BY source_type");
    const chunks = await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM document_chunks c JOIN documents d ON d.id = c.document_id WHERE d.owner_id IS NULL");
    const last = await get<{ completed_at: string | null }>(db, "SELECT completed_at FROM ingest_runs WHERE status = 'completed' ORDER BY started_at DESC LIMIT 1");
    return c.json({
      documents: sources.reduce((n, s) => n + s.n, 0),
      chunks: chunks!.n,
      sources: Object.fromEntries(sources.map((s) => [s.source_type, s.n])),
      embeddingModel: EMBEDDING_MODEL,
      embeddingDim: EMBEDDING_DIM,
      lastIngest: last?.completed_at ?? null,
    });
  })
  .get("/graph", requireUser, async (c) => {
    const q = c.req.query();
    const types = q.types ? q.types.split(",").filter((t): t is EdgeKind => (EDGE_KINDS as string[]).includes(t)) : EDGE_KINDS;
    if (q.center && !(await getDocument(c.env.DB, q.center, userId(c)))) return c.json(missing, 404);
    return c.json(
      await buildGraph(c.env.DB, userId(c), {
        scope: q.scope === "read" ? "read" : "library",
        types,
        center: q.center,
        depth: Math.min(Math.max(Number(q.depth ?? 2) || 2, 1), 4),
      }),
    );
  })
  .get("/documents/:id/related", async (c) => {
    const id = c.req.param("id");
    const viewer = c.get("user")?.id ?? null;
    if (!(await getDocument(c.env.DB, id, viewer))) return c.json(missing, 404);
    const found = await related(c.env, viewer, id).catch((e) => {
      console.error("related papers unavailable", e);
      return [];
    });
    return c.json({ related: found });
  })
  .get("/recommendations/next", requireUser, async (c) => c.json({ recommendation: await readNext(c.env.DB, userId(c)) }))
  .get("/documents/:id/tag-suggestions", requireUser, async (c) => {
    const id = c.req.param("id");
    if (!(await getDocument(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    return c.json({ suggestions: await suggestTags(c.env.DB, userId(c), id) });
  })
  // Queue documents that have no vectors yet (the seed corpus, or after a failure). Call until `queued` is 0.
  .post("/admin/reindex", requireUser, async (c) => {
    if (!c.get("user")!.isAdmin) return c.json({ error: "forbidden" }, 403);
    return c.json({ queued: await queueUnindexed(c.env) }, 202);
  })
  // Load the bundled corpus, or fetch the feeds now rather than at the next scheduled run.
  .post("/ingest", requireUser, async (c) => {
    if (!c.get("user")!.isAdmin) return c.json({ error: "forbidden" }, 403);
    const { mode, sources } = await body(c, IngestRequest);
    return c.json({ queued: mode === "seed" ? await seed(c.env) : await queueFeeds(c.env, sources) }, 202);
  });
