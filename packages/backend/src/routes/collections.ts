import type { FastifyInstance } from "fastify";
import { CollectionItemWrite, CollectionOrder, CollectionPatch, CollectionWrite } from "@curate-ai/shared";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { getDocumentById } from "../db/repo.js";
import {
  CollectionError, addItem, collectionsForDocument, createCollection, deleteCollection, getCollection, listCollections, listItems, removeItem, reorder, updateCollection,
} from "../services/collections.js";

const WRITE = { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
const STATUS = { invalid: 400, not_found: 404, conflict: 409, limit: 429 } as const;
const CODE = { invalid: "invalid_request", not_found: "not_found", conflict: "conflict", limit: "limit_reached" } as const;

export function collectionRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;

  const guard = <T>(reply: { code: (n: number) => { send: (b: unknown) => unknown } }, fn: () => T): T | undefined => {
    try {
      return fn();
    } catch (err) {
      if (err instanceof CollectionError) {
        void reply.code(STATUS[err.code]).send({ error: CODE[err.code], message: err.message });
        return undefined;
      }
      throw err;
    }
  };

  app.get("/api/collections", { preHandler: requireUser }, async (req) => ({ collections: listCollections(db, req.user!.id) }));

  app.post("/api/collections", WRITE, async (req, reply) => {
    const parsed = CollectionWrite.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const made = guard(reply, () => createCollection(db, req.user!.id, parsed.data.name, parsed.data.description));
    if (made) return reply.code(201).send(made);
    return reply;
  });

  // One collection with its papers in order, each with your reading status.
  app.get("/api/collections/:id", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const c = getCollection(db, req.user!.id, id);
    if (!c) return reply.code(404).send({ error: "not_found" });
    return { ...c, items: listItems(db, req.user!.id, id) };
  });

  app.patch("/api/collections/:id", WRITE, async (req, reply) => {
    const parsed = CollectionPatch.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const out = guard(reply, () => updateCollection(db, req.user!.id, (req.params as { id: string }).id, parsed.data));
    if (out) return out;
    return reply;
  });

  // Deleting a collection keeps the papers.
  app.delete("/api/collections/:id", WRITE, async (req, reply) => {
    if (!deleteCollection(db, req.user!.id, (req.params as { id: string }).id)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.post("/api/collections/:id/items", WRITE, async (req, reply) => {
    const parsed = CollectionItemWrite.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const uid = req.user!.id;
    const id = (req.params as { id: string }).id;
    if (!getCollection(db, uid, id)) return reply.code(404).send({ error: "not_found" });
    if (!getDocumentById(db, parsed.data.documentId, uid)) return reply.code(404).send({ error: "not_found" });
    const out = guard(reply, () => addItem(db, uid, id, parsed.data.documentId));
    if (out) return reply.code(out.added ? 201 : 200).send({ items: listItems(db, uid, id) });
    return reply;
  });

  app.delete("/api/collections/:id/items/:documentId", WRITE, async (req, reply) => {
    const p = req.params as { id: string; documentId: string };
    if (!removeItem(db, req.user!.id, p.id, p.documentId)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  // Drag-and-drop ordering: send every document id in the new order.
  app.put("/api/collections/:id/order", WRITE, async (req, reply) => {
    const parsed = CollectionOrder.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const items = guard(reply, () => reorder(db, req.user!.id, (req.params as { id: string }).id, parsed.data.documentIds));
    if (items) return { items };
    return reply;
  });

  // Which of your collections a paper is in.
  app.get("/api/documents/:id/collections", { preHandler: requireUser }, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!getDocumentById(db, id, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    return { collections: collectionsForDocument(db, req.user!.id, id) };
  });
}
