import type { FastifyInstance } from "fastify";
import { requireUser } from "../auth/plugin.js";
import type { JobRunner } from "../services/jobs.js";

export function jobRoutes(app: FastifyInstance, opts: { jobs: JobRunner }): void {
  // A job is visible only to the user who started it; anyone else gets a 404.
  app.get("/api/jobs/:id", { preHandler: requireUser }, async (req, reply) => {
    const job = opts.jobs.get((req.params as { id: string }).id, req.user!.id);
    if (!job) return reply.code(404).send({ error: "not_found" });
    void reply.header("cache-control", "no-store");
    const result = job.result as { documentId?: string } | null;
    return {
      id: job.id,
      status: job.status === "succeeded" ? "done" : job.status,
      ...(result?.documentId ? { documentId: result.documentId } : {}),
      ...(job.error ? { error: job.error } : {}),
      // Extra detail beyond what the app needs: whether the page was indexed or saved as a link, and why.
      ...(job.result ? { result: job.result } : {}),
    };
  });
}
