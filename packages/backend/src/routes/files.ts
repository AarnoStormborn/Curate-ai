import type { FastifyInstance, FastifyRequest } from "fastify";
import multipart from "@fastify/multipart";
import type Database from "better-sqlite3";
import type { Config } from "../config.js";
import type { Embedder } from "../embeddings/types.js";
import { requireUser } from "../auth/plugin.js";
import { countOwnedDocuments, getDocumentOwner } from "../db/repo.js";
import { deleteFileRow, findFileByHash, getFileForDocument, getOwnFile, insertFile, usedBytes } from "../db/files.js";
import { indexDocument } from "../retrieval/indexer.js";
import type { JobRunner } from "../services/jobs.js";
import { FileStoreError, newStorageKey, type FileStore } from "../storage/file-store.js";

interface FileRouteOptions {
  db: Database.Database;
  embedder: Embedder;
  config: Config;
  files: FileStore;
  jobs: JobRunner;
}

const UPLOAD_LIMIT = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
const isPdf = (head: Buffer): boolean => head.subarray(0, 5).toString("latin1") === "%PDF-";

/** Display name from an uploaded filename: no path, no control characters, no extension. */
function titleFromFilename(name: string | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/\.pdf$/i, "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "Untitled PDF").slice(0, 300);
}

/** Parse a single `Range: bytes=...` header. Returns null for none, "invalid" when it cannot be satisfied. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "invalid";
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "invalid";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return "invalid";
  return { start, end };
}

export async function fileRoutes(app: FastifyInstance, opts: FileRouteOptions): Promise<void> {
  const { db, config, files, jobs } = opts;
  const queueExtract = (userId: string, documentId: string): void => {
    // Searchable text is a bonus: the upload has already succeeded, so a full queue is not an error.
    if (jobs.countActive(userId) < 5) jobs.enqueue("extract-text", userId, { documentId });
  };
  await app.register(multipart, { limits: { fileSize: config.MAX_FILE_BYTES + 1, files: 1, fields: 5, fieldSize: 2000, parts: 8 } });

  /**
   * Store the uploaded PDF and record it. Returns the file row, or sends the error response.
   * The blob is written first and removed again on any later failure, so nothing is orphaned.
   */
  async function receive(req: FastifyRequest, reply: Parameters<typeof requireUser>[1], documentId: string | null, makeDocument: (title: string, originalName: string | null) => Promise<string>) {
    const userId = req.user!.id;
    const part = await req.file();
    if (!part) return void reply.code(400).send({ error: "no_file" });
    if (usedBytes(db, userId) >= config.USER_FILE_QUOTA_BYTES) return void reply.code(413).send({ error: "quota_exceeded", quotaBytes: config.USER_FILE_QUOTA_BYTES });

    const key = newStorageKey(userId);
    let stored;
    try {
      stored = await files.put(key, part.file, { maxBytes: config.MAX_FILE_BYTES, acceptHead: isPdf });
    } catch (err) {
      if (err instanceof FileStoreError) {
        const map = { too_large: [413, "file_too_large"], bad_type: [415, "unsupported_file_type"], not_found: [400, "bad_request"] } as const;
        const [status, code] = map[err.code];
        return void reply.code(status).send({ error: code, message: err.message, maxBytes: config.MAX_FILE_BYTES });
      }
      throw err;
    }
    const cleanup = () => files.delete(key).catch(() => undefined);

    if (usedBytes(db, userId) + stored.bytes > config.USER_FILE_QUOTA_BYTES) {
      await cleanup();
      return void reply.code(413).send({ error: "quota_exceeded", quotaBytes: config.USER_FILE_QUOTA_BYTES });
    }
    const dup = findFileByHash(db, userId, stored.sha256);
    if (dup) {
      await cleanup();
      return void reply.code(409).send({ error: "duplicate_file", documentId: dup.documentId, fileId: dup.id });
    }
    try {
      const fields = part.fields as Record<string, { value?: unknown } | undefined>;
      const typed = typeof fields.title?.value === "string" ? fields.title.value.trim().slice(0, 300) : "";
      const originalName = part.filename ? part.filename.slice(0, 255) : null;
      const docId = documentId ?? (await makeDocument(typed || titleFromFilename(part.filename), originalName));
      const row = insertFile(db, { userId, documentId: docId, sha256: stored.sha256, bytes: stored.bytes, mime: "application/pdf", originalName, storageKey: key });
      return { file: row, documentId: docId, created: documentId === null };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  // Upload a PDF as a new private document. Send `title` before the file to name it.
  app.post("/api/documents/upload", { preHandler: requireUser, ...UPLOAD_LIMIT }, async (req, reply) => {
    const userId = req.user!.id;
    if (countOwnedDocuments(db, userId) >= config.MAX_DOCS_PER_USER) {
      return reply.code(429).send({ error: "document_limit_reached", limit: config.MAX_DOCS_PER_USER });
    }
    const out = await receive(req, reply, null, async (title, originalName) => {
      const r = await indexDocument(
        db, opts.embedder,
        // Searchable by title at first; a background job adds the text once the PDF has been read.
        { title, url: null, source: "Upload", sourceType: "manual", summary: null, content: title, tags: [], metadata: { kind: "paper", originalName } },
        userId,
      );
      return r.documentId;
    });
    if (!out) return reply;
    queueExtract(userId, out.documentId);
    return reply.code(201).send({ documentId: out.documentId, fileId: out.file.id, bytes: out.file.bytes });
  });

  // Attach a PDF to one of your own documents, for example a link you saved from a paywalled site.
  app.post("/api/documents/:id/file", { preHandler: requireUser, ...UPLOAD_LIMIT }, async (req, reply) => {
    const userId = req.user!.id;
    const id = (req.params as { id: string }).id;
    if (getDocumentOwner(db, id) !== userId) return reply.code(404).send({ error: "not_found" });
    if (getFileForDocument(db, userId, id)) return reply.code(409).send({ error: "already_has_file" });
    const out = await receive(req, reply, id, async () => id);
    if (!out) return reply;
    queueExtract(userId, id);
    return reply.code(201).send({ documentId: id, fileId: out.file.id, bytes: out.file.bytes });
  });

  // Read the text of one of your uploaded PDFs again (older uploads, or after a failure).
  app.post("/api/documents/:id/extract", { preHandler: requireUser, ...UPLOAD_LIMIT }, async (req, reply) => {
    const userId = req.user!.id;
    const id = (req.params as { id: string }).id;
    if (getDocumentOwner(db, id) !== userId) return reply.code(404).send({ error: "not_found" });
    if (!getFileForDocument(db, userId, id)) return reply.code(409).send({ error: "no_file" });
    if (jobs.countActive(userId) >= 5) return reply.code(429).send({ error: "too_many_jobs" });
    return reply.code(202).send({ jobId: jobs.enqueue("extract-text", userId, { documentId: id }) });
  });

  // Serve a file to its owner only. Same origin as the app, with range support for the PDF viewer.
  app.get("/api/files/:id", { preHandler: requireUser }, async (req, reply) => {
    const file = getOwnFile(db, req.user!.id, (req.params as { id: string }).id);
    if (!file) return reply.code(404).send({ error: "not_found" });
    let size: number;
    try {
      size = (await files.open(file.storageKey)).size;
    } catch {
      return reply.code(404).send({ error: "not_found" });
    }
    const range = parseRange(req.headers.range, size);
    if (range === "invalid") return reply.code(416).header("content-range", `bytes */${size}`).send({ error: "range_not_satisfiable" });
    const opened = await files.open(file.storageKey, range ?? undefined);

    void reply
      .header("content-type", file.mime)
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .header("content-disposition", "inline; filename=\"document.pdf\"")
      .header("accept-ranges", "bytes")
      .header("etag", `"${file.sha256}"`)
      .header("cache-control", "private, max-age=3600");
    if (range) {
      return reply.code(206).header("content-range", `bytes ${range.start}-${range.end}/${size}`).header("content-length", range.end - range.start + 1).send(opened.stream);
    }
    return reply.header("content-length", size).send(opened.stream);
  });

  // Remove the file but keep the document (it becomes a link again).
  app.delete("/api/files/:id", { preHandler: requireUser }, async (req, reply) => {
    const userId = req.user!.id;
    const file = getOwnFile(db, userId, (req.params as { id: string }).id);
    if (!file) return reply.code(404).send({ error: "not_found" });
    deleteFileRow(db, userId, file.id);
    await files.delete(file.storageKey).catch((err) => req.log.warn({ err }, "could not remove file blob"));
    return reply.code(204).send();
  });

  app.get("/api/me/usage", { preHandler: requireUser }, async (req) => ({
    fileBytes: usedBytes(db, req.user!.id),
    fileQuotaBytes: config.USER_FILE_QUOTA_BYTES,
    maxFileBytes: config.MAX_FILE_BYTES,
    documents: countOwnedDocuments(db, req.user!.id),
    documentLimit: config.MAX_DOCS_PER_USER,
  }));
}
