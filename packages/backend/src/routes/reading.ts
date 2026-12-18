import type { FastifyInstance } from "fastify";
import { LibraryPatch, LibraryStatus, ProgressEvent, type ReaderInfo } from "@curate-ai/shared";
import type Database from "better-sqlite3";
import { ZodValidationError } from "../app.js";
import { requireUser } from "../auth/plugin.js";
import { getFileForDocument } from "../db/files.js";
import { getDocumentById } from "../db/repo.js";
import { arxivPdfUrl, parseArxivId } from "../ingestion/arxiv-lookup.js";
import {
  addToLibrary, getLibraryItem, listLibrary, recordProgress, removeFromLibrary, resetProgress, setStatus,
} from "../services/library.js";

const WRITE = { preHandler: requireUser, config: { rateLimit: { max: 600, timeWindow: "1 minute" } } };

/** Decide how the app should open a document. Pure, so every case is easy to test. */
export function readerMode(
  doc: { url: string | null; content: string; metadata: Record<string, unknown> },
  file: { id: string } | null,
): Omit<ReaderInfo, "lastPosition"> {
  if (file) return { mode: "pdf", fileId: file.id, fileUrl: `/api/files/${file.id}` };
  // arXiv is the one host known to allow the browser to load its PDFs directly.
  const arxivId = (doc.metadata.arxivId as string | undefined) ?? (doc.url ? parseArxivId(doc.url) : null);
  if (arxivId) return { mode: "pdf", pdfUrl: arxivPdfUrl(arxivId), url: doc.url };
  // Any other PDF link may refuse cross-origin reads, so open it elsewhere and offer upload.
  const linkOnly = doc.metadata.linkOnly === true;
  if (linkOnly || !doc.content.trim()) return { mode: "external", url: (doc.metadata.pdfUrl as string | undefined) ?? doc.url };
  return { mode: "text", url: doc.url };
}

export function readingRoutes(app: FastifyInstance, opts: { db: Database.Database }): void {
  const { db } = opts;

  // How to open a document. Anyone can open public documents; signed-in users get their resume position.
  app.get("/api/documents/:id/reader", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const userId = req.user?.id ?? null;
    const doc = getDocumentById(db, id, userId);
    if (!doc) return reply.code(404).send({ error: "not_found" });
    const file = userId ? getFileForDocument(db, userId, id) : null;
    const lastPosition = userId ? getLibraryItem(db, userId, id)?.lastPosition ?? null : null;
    void reply.header("cache-control", "private, no-store");
    return { reader: { ...readerMode({ url: doc.url ?? null, content: doc.content, metadata: doc.metadata }, file), lastPosition } satisfies ReaderInfo };
  });

  app.get("/api/library", { preHandler: requireUser }, async (req) => {
    const q = req.query as Record<string, string | undefined>;
    const status = LibraryStatus.safeParse(q.status);
    const sort = (["recent", "saved", "title"] as const).find((s) => s === q.sort);
    return {
      items: listLibrary(db, req.user!.id, {
        ...(status.success ? { status: status.data } : {}),
        ...(sort ? { sort } : {}),
        limit: Math.min(Number(q.limit ?? 50) || 50, 200),
        offset: Math.max(Number(q.offset ?? 0) || 0, 0),
      }),
    };
  });

  app.get("/api/library/:documentId", { preHandler: requireUser }, async (req, reply) => {
    const item = getLibraryItem(db, req.user!.id, (req.params as { documentId: string }).documentId);
    if (!item) return reply.code(404).send({ error: "not_found" });
    return { item };
  });

  // Save a document to your library. Only documents you can see (public, or your own) can be saved.
  app.put("/api/library/:documentId", WRITE, async (req, reply) => {
    const documentId = (req.params as { documentId: string }).documentId;
    if (!getDocumentById(db, documentId, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    const { item, created } = addToLibrary(db, req.user!.id, documentId);
    return reply.code(created ? 201 : 200).send({ item });
  });

  // Removing from the library keeps notes.
  app.delete("/api/library/:documentId", WRITE, async (req, reply) => {
    if (!removeFromLibrary(db, req.user!.id, (req.params as { documentId: string }).documentId)) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });

  app.patch("/api/library/:documentId", WRITE, async (req, reply) => {
    const parsed = LibraryPatch.safeParse(req.body);
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const item = setStatus(db, req.user!.id, (req.params as { documentId: string }).documentId, parsed.data.status);
    if (!item) return reply.code(404).send({ error: "not_found" });
    return { item };
  });

  // Reading heartbeat. Opening a document creates its library item.
  app.post("/api/library/:documentId/progress", WRITE, async (req, reply) => {
    const parsed = ProgressEvent.safeParse(req.body ?? {});
    if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
    const documentId = (req.params as { documentId: string }).documentId;
    if (!getDocumentById(db, documentId, req.user!.id)) return reply.code(404).send({ error: "not_found" });
    return { item: recordProgress(db, req.user!.id, documentId, parsed.data) };
  });

  app.post("/api/library/:documentId/reset", WRITE, async (req, reply) => {
    const item = resetProgress(db, req.user!.id, (req.params as { documentId: string }).documentId);
    if (!item) return reply.code(404).send({ error: "not_found" });
    return { item };
  });
}
