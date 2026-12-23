import { getDocumentProxy } from "unpdf";
import { get, run, stmt } from "./db.js";
import { documentOwner, getDocument } from "./documents.js";
import type { Env } from "./env.js";
import { UserFacingError } from "./errors.js";

const MIN_TEXT_CHARS = 200;
const MAX_PAGES = 400;
// D1 limits a row to 2 MB, and the keyword index keeps its own copy.
const MAX_CHARS = 600_000;

/** Join hyphenated line breaks, collapse runs of space and blank lines, cap the length. */
export const cleanText = (raw: string): string =>
  raw
    .replace(/\u0000/g, "")
    .replace(/(\w)-\n(\w)/g, "$1$2")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_CHARS);

/** Null when the file cannot be parsed. */
async function readPdf(bytes: Uint8Array): Promise<{ pages: number; text: string } | null> {
  try {
    const pdf = await getDocumentProxy(bytes, { disableFontFace: true });
    try {
      const out: string[] = [];
      for (let i = 1; i <= Math.min(pdf.numPages, MAX_PAGES); i++) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        out.push(content.items.map((it) => ("str" in it ? it.str + ("hasEOL" in it && it.hasEOL ? "\n" : " ") : "")).join(""));
        page.cleanup();
      }
      return { pages: pdf.numPages, text: cleanText(out.join("\n\n")) };
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch {
    return null;
  }
}

/** Make an uploaded PDF keyword-searchable. A scan or unreadable file is marked so it is not retried. */
export async function extractText(env: Env, userId: string, documentId: string): Promise<{ status: "indexed" | "no_text"; chars: number; documentId: string }> {
  const db = env.DB;
  if ((await documentOwner(db, documentId)) !== userId) throw new UserFacingError("That document no longer exists.");
  const file = await get<{ storage_key: string }>(db, "SELECT storage_key FROM files WHERE document_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", documentId, userId);
  if (!file) throw new UserFacingError("That document has no PDF to read.");
  const blob = await env.FILES.get(file.storage_key);
  if (!blob) throw new UserFacingError("The PDF could not be read.");
  const result = await readPdf(new Uint8Array(await blob.arrayBuffer()));
  // The document may have been deleted while we worked.
  const doc = await getDocument(db, documentId, userId);
  if (!doc) throw new UserFacingError("That document no longer exists.");
  if (!result || result.text.length < MIN_TEXT_CHARS) {
    await run(db, "UPDATE documents SET metadata = ? WHERE id = ?", JSON.stringify({ ...doc.metadata, textExtracted: false }), documentId);
    return { status: "no_text", chars: 0, documentId };
  }
  const { text, pages } = result;
  await db.batch([
    stmt(db, "DELETE FROM documents_fts WHERE rowid = (SELECT rowid FROM documents WHERE id = ?)", documentId),
    stmt(
      db,
      "UPDATE documents SET content = ?, summary = ?, metadata = ? WHERE id = ?",
      text, text.slice(0, 280).replace(/\s+/g, " ").trim(), JSON.stringify({ ...doc.metadata, textExtracted: true, pages }), documentId,
    ),
    stmt(
      db,
      `INSERT INTO documents_fts (rowid, title, content, tags)
       SELECT rowid, title, content, (SELECT COALESCE(group_concat(value, ' '), '') FROM json_each(documents.tags)) FROM documents WHERE id = ?`,
      documentId,
    ),
  ]);
  return { status: "indexed", chars: text.length, documentId };
}
