import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { getDocumentById } from "../db/repo.js";
import {
  OrganizeError, addTag, createLink, deleteLink, deleteTag, listLinks, listTags, removeTagFromDocument, renameTag, tagsForDocument,
} from "../services/organize.js";

const WRITE = { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
const STATUS = { invalid: 400, not_found: 404, conflict: 409, limit: 429 } as const;
const NAME = z.object({ name: z.string().max(200) }).strict();
const LinkInput = z
  .object({
    fromType: z.literal("document"),
    fromId: z.string().min(1).max(100),
    toType: z.literal("document"),
    toId: z.string().min(1).max(100),
    label: z.string().trim().max(200).optional(),
  })
  .strict();

export function organizeRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;

  const guard = <T>(reply: { code: (n: number) => { send: (b: unknown) => unknown } }, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof OrganizeError) {
        void reply.code(STATUS[err.code]).send({ error: err.code === "invalid" ? "invalid_request" : err.code === "limit" ? "limit_reached" : err.code, message: err.message });
        return undefined;
      }
      throw err;
    }
  };

  app.get("/api/tags", { preHandler: requireUser }, async (req) => ({ tags: listTags(db, req.user!.id) }));

  app.get("/api/documents/:id/tags", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getDocumentById(db, id, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    return { tags: tagsForDocument(db, req.user!.id, id) };
  });

  // Tags are yours alone, even on public documents.
  app.post("/api/documents/:id/tags", WRITE, async (req, reply) => {
    const parsed = NAME.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const id = (req.params as { id: string }).id;
    if (!getDocumentById(db, id, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    const out = guard(reply, () => addTag(db, req.user!.id, id, parsed.data.name));
    if (out) return reply.code(out.created ? 201 : 200).send(out.tag);
    return reply;
  });

  app.delete("/api/documents/:id/tags/:tagId", WRITE, async (req, reply) => {
    const p = req.params as { id: string; tagId: string };
    if (!removeTagFromDocument(db, req.user!.id, p.id, p.tagId)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.patch("/api/tags/:id", WRITE, async (req, reply) => {
    const parsed = NAME.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const out = guard(reply, () => renameTag(db, req.user!.id, (req.params as { id: string }).id, parsed.data.name));
    if (out) return out;
    return reply;
  });

  app.delete("/api/tags/:id", WRITE, async (req, reply) => {
    if (!deleteTag(db, req.user!.id, (req.params as { id: string }).id)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.get("/api/links", { preHandler: requireUser }, async (req) => ({
    links: listLinks(db, req.user!.id, (req.query as { documentId?: string }).documentId),
  }));

  // Link two documents you can see. Used by the graph's "connect" gesture.
  app.post("/api/links", WRITE, async (req, reply) => {
    const parsed = LinkInput.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const { fromId, toId, label } = parsed.data;
    const uid = req.user!.id;
    if (!getDocumentById(db, fromId, uid) || !getDocumentById(db, toId, uid)) return reply.code(404).send({ error: "not_found" });
    const out = guard(reply, () => createLink(db, uid, fromId, toId, label ?? ""));
    if (out) return reply.code(out.created ? 201 : 200).send(out.link);
    return reply;
  });

  app.delete("/api/links/:id", WRITE, async (req, reply) => {
    if (!deleteLink(db, req.user!.id, (req.params as { id: string }).id)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
