import type Database from "better-sqlite3";
import { getFileForDocument } from "../db/files.js";
import { getDocumentById, getDocumentChunks, getDocumentOwner, insertChunks, insertFtsRow, insertVectorRows, vecScope } from "../db/repo.js";
import type { Embedder } from "../embeddings/types.js";
import { chunkText } from "../retrieval/chunker.js";
import type { PdfExtractor } from "../pdf/extract.js";
import type { FileStore } from "../storage/file-store.js";
import { UserFacingError } from "./jobs.js";

export const MIN_TEXT_CHARS = 200;

export interface ExtractDeps {
  db: Database.Database;
  embedder: Embedder;
  files: FileStore;
  extractor: PdfExtractor;
}

async function readAll(files: FileStore, key: string): Promise<Buffer> {
  const { stream } = await files.open(key);
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(chunk as Buffer);
  return Buffer.concat(parts);
}

/**
 * Read the text out of a document's uploaded PDF and make it searchable (keyword and meaning).
 * A scan or an unreadable file keeps working as before and is marked so it is not retried.
 */
export async function extractDocumentText(deps: ExtractDeps, userId: string, documentId: string): Promise<{ status: "indexed" | "no_text"; chars: number }> {
  const { db } = deps;
  if (getDocumentOwner(db, documentId) !== userId) throw new UserFacingError("That document no longer exists.");
  const file = getFileForDocument(db, userId, documentId);
  if (!file) throw new UserFacingError("That document has no PDF to read.");
  const doc = getDocumentById(db, documentId, userId)!;

  let bytes: Buffer;
  try {
    bytes = await readAll(deps.files, file.storageKey);
  } catch {
    throw new UserFacingError("The PDF could not be read.");
  }
  const result = await deps.extractor(bytes);
  const mark = (extra: Record<string, unknown>): void => {
    db.prepare("UPDATE documents SET metadata = ? WHERE id = ?").run(JSON.stringify({ ...doc.metadata, ...extra }), documentId);
  };
  if (!result || result.text.length < MIN_TEXT_CHARS) {
    mark({ textExtracted: false });
    return { status: "no_text", chars: 0 };
  }

  const text = result.text;
  const chunks = chunkText(text).map((content, index) => ({ index, content }));
  const embeddings = await deps.embedder.embed(chunks.map((c) => c.content));
  // The document may have been deleted or replaced while we worked.
  if (getDocumentOwner(db, documentId) !== userId) throw new UserFacingError("That document no longer exists.");

  db.transaction(() => {
    const row = db.prepare("SELECT rowid, title, tags FROM documents WHERE id = ?").get(documentId) as { rowid: number; title: string; tags: string };
    const old = getDocumentChunks(db, documentId).map((c) => c.id);
    const delVec = db.prepare("DELETE FROM chunks_vec WHERE rowid = ?");
    for (const id of old) delVec.run(BigInt(id));
    db.prepare("DELETE FROM document_chunks WHERE document_id = ?").run(documentId);
    db.prepare("UPDATE documents SET content = ?, summary = ? WHERE id = ?").run(text, text.slice(0, 280).replace(/\s+/g, " ").trim(), documentId);
    const ids = insertChunks(db, documentId, chunks);
    insertVectorRows(db, ids.map((rowid, i) => ({ rowid, embedding: embeddings[i]! })), vecScope(userId));
    db.prepare("DELETE FROM documents_fts WHERE rowid = ?").run(row.rowid);
    insertFtsRow(db, row.rowid, row.title, text, JSON.parse(row.tags) as string[]);
    mark({ textExtracted: true, pages: result.pages });
  })();
  return { status: "indexed", chars: text.length };
}
