import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/plugin.js";
import type { JobRunner } from "../services/jobs.js";

export function jobRoutes(app: FastifyInstance, opts: { jobs: JobRunner }): void {
  // A job is visible only to the user who started it; anyone else gets a 404.
  app.get("/api/jobs/:id", { preHandler: requireUser }, async (req, reply) => {
    const job = opts.jobs.get((req.params as { id: string }).id, req.user!.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    void reply.header("cache-control", "no-store");
    return { job };
  });
}
