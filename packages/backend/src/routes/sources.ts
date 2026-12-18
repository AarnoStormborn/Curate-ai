import type { FastifyInstance } from "fastify";
import { SourceInput, SourcePatch } from "@curate-ai/shared";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { createSource, deleteSource, getSource, listSources, updateSource } from "../db/sources.js";

const MAX_SOURCES_PER_USER = 200;

/**
 * Where a user reads from and what they pay for. Records names, costs and renewal dates only.
 * The app never accepts or stores a login for another site (unknown fields are rejected).
 */
export function sourceRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;
  const guard = { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };

  app.get("/api/sources", { preHandler: requireUser }, async (req) => ({ sources: listSources(db, req.user!.id) }));

  app.get("/api/sources/:id", { preHandler: requireUser }, async (req, reply) => {
    const source = getSource(db, req.user!.id, (req.params as { id: string }).id);
    if (!source) return reply.code(404).send({ error: "not_found" });
    return { source };
  });

  app.post("/api/sources", guard, async (req, reply) => {
    const parsed = SourceInput.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    if (listSources(db, req.user!.id).length >= MAX_SOURCES_PER_USER) {
      return reply.code(429).send({ error: "source_limit_reached", limit: MAX_SOURCES_PER_USER });
    }
    void reply.code(201);
    return { source: createSource(db, req.user!.id, parsed.data) };
  });

  app.patch("/api/sources/:id", guard, async (req, reply) => {
    const parsed = SourcePatch.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const source = updateSource(db, req.user!.id, (req.params as { id: string }).id, parsed.data);
    if (!source) return reply.code(404).send({ error: "not_found" });
    return { source };
  });

  app.delete("/api/sources/:id", guard, async (req, reply) => {
    if (!deleteSource(db, req.user!.id, (req.params as { id: string }).id)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
