import type { FastifyInstance } from "fastify";
import { DiscoverImportRequest, DiscoveryProvider } from "@curate-ai/shared";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import type { JobRunner } from "../services/jobs.js";
import { DiscoveryUnavailable, MAX_DISCOVER_PER_PROVIDER, discover, type DiscoveryDeps } from "../services/discovery.js";

const MAX_ACTIVE_IMPORTS = 5;

export function discoverRoutes(app: FastifyInstance, opts: { deps: DiscoveryDeps; jobs: JobRunner }): void {
  // Live search of OpenAlex and arXiv. Signed-in only, because each search can reach an outside service.
  app.get("/api/discover", { preHandler: requireUser, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const text = (q.q ?? "").trim().replace(/\s+/g, " ");
    if (text.length < 2 || text.length > 200) throw new ZodValidationError({ formErrors: [], fieldErrors: { q: ["Use 2 to 200 characters."] } });
    const one = DiscoveryProvider.safeParse(q.provider);
    const limit = Math.min(Math.max(Number(q.limit ?? 10) || 10, 1), MAX_DISCOVER_PER_PROVIDER);
    void reply.header("cache-control", "private, no-store");
    try {
      return await discover(opts.deps, req.user!.id, text, { providers: one.success ? [one.data] : ["openalex", "arxiv"], limit });
    } catch (e) {
      if (e instanceof DiscoveryUnavailable) return reply.code(502).send({ error: "discovery_unavailable", message: e.message });
      throw e;
    }
  });

  // Add a result to your documents. Runs as a background job; poll /api/jobs/:id like add-by-link.
  app.post("/api/discover/import", { preHandler: requireUser, config: { rateLimit: { max: 30, timeWindow: "1 minute" } } }, async (req, reply) => {
    const parsed = DiscoverImportRequest.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const userId = req.user!.id;
    if (opts.jobs.countActive(userId) >= MAX_ACTIVE_IMPORTS) return reply.code(429).send({ error: "too_many_imports", limit: MAX_ACTIVE_IMPORTS });
    const jobId = opts.jobs.enqueue("import-discovery", userId, parsed.data);
    return reply.code(202).send({ jobId });
  });
}
