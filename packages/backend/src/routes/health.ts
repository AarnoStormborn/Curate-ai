import type { FastifyInstance } from "fastify";
import type Database from "better-sqlite3";

export function healthRoutes(app: FastifyInstance, opts: { db?: Database.Database } = {}): void {
  // Used by the container health check: answers only if the database does.
  app.get("/api/health", async (_req, reply) => {
    try {
      opts.db?.prepare("SELECT 1").get();
    } catch {
      return reply.code(503).send({ status: "unavailable", service: "curate-ai" });
    }
    return { status: "ok", service: "curate-ai" };
  });
}
