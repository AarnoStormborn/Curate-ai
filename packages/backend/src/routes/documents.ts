import type { FastifyInstance } from "fastify";
import { DocumentInput, UrlImportRequest } from "@curate-ai/shared";
import type Database from "better-sqlite3";
import type { Config } from "../config.js";
import type { Embedder } from "../embeddings/types.js";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { indexDocument } from "../retrieval/indexer.js";
import type { JobRunner } from "../services/jobs.js";
import { storageKeysForDocument } from "../db/files.js";
import type { FileStore } from "../storage/file-store.js";
import {
  countOwnedDocuments,
  deleteDocument,
  getDocumentById,
  getDocumentChunks,
  getDocumentOwner,
  listDocuments,
} from "../db/repo.js";

interface DocumentOptions {
  db: Database.Database;
  embedder: Embedder;
  config: Config;
  jobs: JobRunner;
  files: FileStore;
}

/** Imports fetch from the network, so each user may have only a few running at once. */
const MAX_ACTIVE_IMPORTS = 5;

const WRITE_LIMIT = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };

export function documentRoutes(app: FastifyInstance, opts: DocumentOptions): void {
  // Reads: the public corpus plus the viewer's own documents. Someone else's private document is a 404.
  app.get("/api/documents", async (req) => {
    const q = req.query as Record<string, unknown>;
    const limit = Math.min(Number(q.limit ?? 50) || 50, 200);
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0);
    return { documents: listDocuments(opts.db, limit, offset, req.user?.id ?? null) };
  });

  app.get("/api/documents/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const doc = getDocumentById(opts.db, id, req.user?.id ?? null);
    if (!doc) {
      void reply.code(404).send({ error: "not_found" });
      return;
    }
    return { document: doc, chunks: getDocumentChunks(opts.db, id) };
  });

  // Anything a user adds is private to them, whatever it claims to be or where it came from.
  app.post("/api/documents", { preHandler: requireUser, ...WRITE_LIMIT }, async (req, reply) => {
    const parsed = DocumentInput.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const userId = req.user!.id;
    if (countOwnedDocuments(opts.db, userId) >= opts.config.MAX_DOCS_PER_USER) {
      void reply.code(429).send({ error: "document_limit_reached", limit: opts.config.MAX_DOCS_PER_USER });
      return;
    }
    const input = { ...parsed.data, sourceType: "manual" as const };
    const result = await indexDocument(opts.db, opts.embedder, input, userId);
    if (result.skipped) {
      void reply.code(409).send({ error: "duplicate_url", documentId: result.documentId });
      return;
    }
    void reply.code(201);
    return { documentId: result.documentId, chunkCount: result.chunkCount };
  });

  // Add a link. The fetch and indexing run as a background job; poll GET /api/jobs/:id.
  app.post("/api/documents/url", { preHandler: requireUser, ...WRITE_LIMIT }, async (req, reply) => {
    const parsed = UrlImportRequest.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const userId = req.user!.id;
    if (opts.jobs.countActive(userId) >= MAX_ACTIVE_IMPORTS) {
      void reply.code(429).send({ error: "too_many_imports", limit: MAX_ACTIVE_IMPORTS });
      return;
    }
    const jobId = opts.jobs.enqueue("import-url", userId, parsed.data);
    void reply.code(202);
    return { jobId };
  });

  // Owners delete their own documents. Only admins can delete public ones.
  app.delete("/api/documents/:id", { preHandler: requireUser, ...WRITE_LIMIT }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const user = req.user!;
    const owner = getDocumentOwner(opts.db, id);
    const allowed = owner === user.id || (owner === null && user.isAdmin);
    if (owner === undefined || (owner !== null && owner !== user.id)) {
      void reply.code(404).send({ error: "not_found" });
      return;
    }
    if (!allowed) {
      void reply.code(403).send({ error: "forbidden" });
      return;
    }
    // Rows first, then the files they pointed to. A leftover blob is only wasted space; a dangling row would be a broken document.
    const keys = storageKeysForDocument(opts.db, id);
    deleteDocument(opts.db, id);
    await Promise.all(keys.map((k) => opts.files.delete(k).catch((err) => req.log.warn({ err }, "could not remove file blob"))));
    void reply.code(204);
    return;
  });
}
