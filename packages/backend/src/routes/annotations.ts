import type { FastifyInstance } from "fastify";
import { AnnotationInput, AnnotationKind, AnnotationPatch } from "@curate-ai/shared";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { getDocumentById } from "../db/repo.js";
import {
  AnnotationError, createAnnotation, deleteAnnotation, getAnnotation, listForDocument, searchAnnotations, updateAnnotation,
} from "../services/annotations.js";

const WRITE = { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
const STATUS = { invalid: 400, not_found: 404, limit: 429 } as const;

export function annotationRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;

  // Run a service call and turn its rule violations into clean responses.
  const guard = <T>(reply: { code: (n: number) => { send: (b: unknown) => unknown } }, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof AnnotationError) {
        void reply.code(STATUS[err.code]).send({ error: err.code === "limit" ? "annotation_limit" : err.code === "invalid" ? "invalid_annotation" : "not_found", message: err.message });
        return undefined;
      }
      throw err;
    }
  };

  // Your highlights, notes and replies on one document.
  app.get("/api/documents/:id/annotations", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getDocumentById(db, id, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    return { annotations: listForDocument(db, req.user!.id, id) };
  });

  // Search or browse everything you have written. Private: other people's notes never appear.
  app.get("/api/annotations", { preHandler: requireUser }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const kind = AnnotationKind.safeParse(q.kind);
    return {
      annotations: searchAnnotations(db, req.user!.id, {
        q: q.q?.slice(0, 500),
        documentId: q.documentId,
        kind: kind.success ? kind.data : undefined,
        limit: Math.min(Number(q.limit ?? 50) || 50, 200),
        offset: Math.max(Number(q.offset ?? 0) || 0, 0),
      }),
    };
  });

  app.post("/api/annotations", WRITE, async (req, reply) => {
    const parsed = AnnotationInput.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    // You can annotate any document you can see: public ones, or your own.
    if (!getDocumentById(db, parsed.data.documentId, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    const created = guard(reply, () => createAnnotation(db, req.user!.id, parsed.data));
    if (created) return reply.code(201).send({ annotation: created });
    return reply;
  });

  app.get("/api/annotations/:id", { preHandler: requireUser }, async (req, reply) => {
    const a = getAnnotation(db, req.user!.id, (req.params as { id: string }).id);
    if (!a) return reply.code(404).send({ error: "not_found" });
    return { annotation: a };
  });

  app.patch("/api/annotations/:id", WRITE, async (req, reply) => {
    const parsed = AnnotationPatch.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const updated = guard(reply, () => updateAnnotation(db, req.user!.id, (req.params as { id: string }).id, parsed.data));
    if (updated) return { annotation: updated };
    return reply;
  });

  app.delete("/api/annotations/:id", WRITE, async (req, reply) => {
    if (!deleteAnnotation(db, req.user!.id, (req.params as { id: string }).id)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
