import { randomUUID } from "node:crypto";
import type { Document, DocumentInput } from "@curate-ai/shared";
import { all, get, stmt, type DB } from "./db.js";

export interface DocumentRow {
  id: string;
  title: string;
  url: string | null;
  source: string;
  source_type: string;
  summary: string | null;
  content: string;
  tags: string;
  metadata: string;
  published_at: string | null;
  created_at: string;
}

function rowToDocument(row: DocumentRow): Document {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    source: row.source,
    sourceType: row.source_type as Document["sourceType"],
    summary: row.summary,
    content: row.content,
    tags: JSON.parse(row.tags) as string[],
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
    publishedAt: row.published_at,
    createdAt: row.created_at,
  };
}

const VISIBLE = "(owner_id IS NULL OR owner_id = ?)";

/** A document the viewer may see (public, or their own). Anything else is null, as if absent. */
export async function getDocument(db: DB, id: string, viewer: string | null): Promise<Document | null> {
  const row = await get<DocumentRow>(db, `SELECT * FROM documents WHERE id = ? AND ${VISIBLE}`, id, viewer);
  return row ? rowToDocument(row) : null;
}

export async function listDocuments(db: DB, limit: number, offset: number, viewer: string | null): Promise<Document[]> {
  return (await all<DocumentRow>(db, `SELECT * FROM documents WHERE ${VISIBLE} ORDER BY created_at DESC LIMIT ? OFFSET ?`, viewer, limit, offset)).map(rowToDocument);
}

export const MAX_DOCS_PER_USER = 1000;

export async function countOwned(db: DB, ownerId: string): Promise<number> {
  return (await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM documents WHERE owner_id = ?", ownerId))!.n;
}

/** Who owns a document: null = public, undefined = no such document. */
export async function documentOwner(db: DB, id: string): Promise<string | null | undefined> {
  return (await get<{ owner_id: string | null }>(db, "SELECT owner_id FROM documents WHERE id = ?", id))?.owner_id;
}

const indexRow = (db: DB, id: string) =>
  stmt(
    db,
    `INSERT INTO documents_fts (rowid, title, content, tags)
     SELECT rowid, title, content, (SELECT COALESCE(group_concat(value, ' '), '') FROM json_each(documents.tags)) FROM documents WHERE id = ?`,
    id,
  );
const unindex = (db: DB, id: string) => stmt(db, "DELETE FROM documents_fts WHERE rowid = (SELECT rowid FROM documents WHERE id = ?)", id);

/** Keyword index only; chunks and vectors arrive with semantic search. Returns the existing id for a repeated URL. */
export async function addDocument(db: DB, input: DocumentInput, ownerId: string | null, sourceId: string | null = null): Promise<{ documentId: string; skipped: boolean }> {
  if (input.url) {
    const found = await get<{ id: string }>(db, "SELECT id FROM documents WHERE url = ? AND owner_id IS ?", input.url, ownerId);
    if (found) return { documentId: found.id, skipped: true };
  }
  const id = randomUUID();
  await db.batch([
    stmt(
      db,
      `INSERT INTO documents (id, owner_id, source_id, title, url, source, source_type, summary, content, tags, metadata, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, ownerId, sourceId, input.title, input.url ?? null, input.source, input.sourceType, input.summary ?? null, input.content,
      JSON.stringify(input.tags), JSON.stringify(input.metadata), input.publishedAt ?? null,
    ),
    indexRow(db, id),
  ]);
  return { documentId: id, skipped: false };
}

/** `source` is the chosen source (null clears it); undefined leaves it alone. */
export async function editDocument(db: DB, id: string, title: string | undefined, source: { id: string | null; name: string | null } | undefined): Promise<void> {
  await db.batch([
    unindex(db, id),
    ...(source ? [stmt(db, "UPDATE documents SET source_id = ?, source = COALESCE(?, source) WHERE id = ?", source.id, source.name, id)] : []),
    ...(title === undefined ? [] : [stmt(db, "UPDATE documents SET title = ? WHERE id = ?", title, id)]),
    indexRow(db, id),
  ]);
}

/** The keyword index does not cascade, so it goes first. */
export async function deleteDocument(db: DB, id: string): Promise<void> {
  await db.batch([unindex(db, id), stmt(db, "DELETE FROM documents WHERE id = ?", id)]);
}
