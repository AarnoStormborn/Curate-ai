import type { FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { requireUser } from "../auth/plugin.js";
import { getDocumentById } from "../db/repo.js";
import { EDGE_KINDS, buildGraph, type EdgeKind } from "../services/graph.js";
import { readNext, related, suggestTags } from "../services/recommend.js";
import { buildWorkbench } from "../services/workbench.js";

export function insightRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;
  const noStore = { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };

  // The desk: continue reading, the week's rhythm, an older note.
  app.get("/api/workbench", noStore, async (req, reply) => {
    void reply.header("cache-control", "private, no-store");
    return buildWorkbench(db, req.user!.id);
  });

  // The reading graph. `scope=library|read`, `types=similar,tag,author,link`, `center=<documentId>&depth=1..4`.
  app.get("/api/graph", noStore, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const types = q.types ? (q.types.split(",").filter((t): t is EdgeKind => (EDGE_KINDS as string[]).includes(t))) : EDGE_KINDS;
    if (q.center && !getDocumentById(db, q.center, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    void reply.header("cache-control", "private, no-store");
    return buildGraph(db, req.user!.id, {
      scope: q.scope === "read" ? "read" : "library",
      types,
      center: q.center,
      depth: Math.min(Math.max(Number(q.depth ?? 2) || 2, 1), 4),
    });
  });

  // Anyone may ask for papers like a public one; results never include other people's private documents.
  app.get("/api/documents/:id/related", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const userId = req.user?.id ?? null;
    if (!getDocumentById(db, id, userId)) return reply.code(404).send({ error: "not_found" });
    void reply.header("cache-control", "private, no-store");
    return { related: related(db, userId, id) };
  });

  app.get("/api/recommendations/next", noStore, async (req, reply) => {
    void reply.header("cache-control", "private, no-store");
    return { recommendation: readNext(db, req.user!.id) };
  });

  app.get("/api/documents/:id/tag-suggestions", noStore, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getDocumentById(db, id, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    return { suggestions: suggestTags(db, req.user!.id, id) };
  });
}
