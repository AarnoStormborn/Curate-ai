import type { FastifyInstance } from "fastify";
import { SearchRequest } from "@curate-ai/shared";
import type { SearchService } from "../retrieval/search.js";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { noveltyFor } from "../services/recommend.js";
import { searchAnnotations } from "../services/annotations.js";

interface SearchOptions {
  search: SearchService;
  db: Database.Database;
}

function parseSearchQuery(query: Record<string, unknown>): SearchRequest {
  const parsed = SearchRequest.safeParse({
    q: query.q,
    limit: query.limit !== undefined ? Number(query.limit) : undefined,
    hybrid: query.hybrid !== undefined ? query.hybrid !== "false" : undefined,
    mode: query.mode,
    sourceType: query.sourceType,
    from: query.from,
    to: query.to,
    includeSnippet: query.includeSnippet !== undefined ? query.includeSnippet !== "false" : undefined,
  });
  if (!parsed.success) {
    throw new ZodValidationError(parsed.error.flatten());
  }
  return parsed.data;
}

export function searchRoutes(app: FastifyInstance, opts: SearchOptions): void {
  app.get("/api/search", { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } }, async (req, reply) => {
    const query = req.query as Record<string, unknown>;
    void reply.header("cache-control", "no-store");

    // Your own notes and highlights, ranked by relevance. Private: only the signed-in author's.
    if (query.scope === "notes") {
      if (!req.user) return reply.code(401).send({ error: "unauthorized" });
      const q = typeof query.q === "string" ? query.q.trim().slice(0, 500) : "";
      if (!q) throw new ZodValidationError({ formErrors: [], fieldErrors: { q: ["Required"] } });
      const hits = searchAnnotations(opts.db, req.user.id, { q, limit: Math.min(Number(query.limit) || 20, 50), offset: 0 });
      return {
        results: hits.map((h) => ({
          annotationId: h.id,
          documentId: h.documentId,
          title: h.documentTitle,
          page: h.anchor && h.anchor.type === "pdf" ? h.anchor.page : null,
          ...(h.anchor?.quote ? { quote: h.anchor.quote } : {}),
          text: h.bodyMd || h.anchor?.quote || "",
        })),
      };
    }

    const searchReq = parseSearchQuery(query);
    const response = await opts.search.search(searchReq, req.user?.id ?? null);
    // "New to you" / "familiar": only for signed-in users with a few papers saved, and similarity only.
    if (req.user && response.results.length > 0) {
      const novelty = noveltyFor(opts.db, req.user.id, response.results.map((r) => r.documentId));
      if (novelty.size > 0) {
        return { ...response, results: response.results.map((r) => (novelty.has(r.documentId) ? { ...r, novelty: novelty.get(r.documentId)! } : r)) };
      }
    }
    return response;
  });
}
