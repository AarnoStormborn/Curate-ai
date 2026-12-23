import { randomUUID } from "node:crypto";
import type { CollectionItem, CollectionSummary } from "@curate-ai/shared";
import { all, get, run, stmt, type DB } from "./db.js";
import { RuleError } from "./errors.js";

export const MAX_COLLECTIONS_PER_USER = 100;
export const MAX_ITEMS_PER_COLLECTION = 500;

interface Row { id: string; name: string; description: string; created_at: string; updated_at: string; count: number; finished: number }

const toSummary = (r: Row): CollectionSummary => ({
  id: r.id, name: r.name, description: r.description, count: r.count, finished: r.finished, createdAt: r.created_at, updatedAt: r.updated_at,
});

const SELECT = `
  SELECT c.id, c.name, c.description, c.created_at, c.updated_at,
    (SELECT COUNT(*) FROM collection_items i WHERE i.collection_id = c.id) AS count,
    (SELECT COUNT(*) FROM collection_items i JOIN library_items li ON li.document_id = i.document_id AND li.user_id = c.user_id
       WHERE i.collection_id = c.id AND li.status = 'finished') AS finished
  FROM collections c`;

const touch = (db: DB, id: string) => stmt(db, "UPDATE collections SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", id);
const TAKEN = "You already have a collection with that name.";

export async function listCollections(db: DB, userId: string): Promise<CollectionSummary[]> {
  return (await all<Row>(db, `${SELECT} WHERE c.user_id = ? ORDER BY c.name COLLATE NOCASE`, userId)).map(toSummary);
}

export async function getCollection(db: DB, userId: string, id: string): Promise<CollectionSummary | null> {
  const r = await get<Row>(db, `${SELECT} WHERE c.user_id = ? AND c.id = ?`, userId, id);
  return r ? toSummary(r) : null;
}

async function mustGet(db: DB, userId: string, id: string): Promise<CollectionSummary> {
  const c = await getCollection(db, userId, id);
  if (!c) throw new RuleError("not_found", "No such collection.");
  return c;
}

export async function createCollection(db: DB, userId: string, name: string, description = ""): Promise<CollectionSummary> {
  const { n } = (await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM collections WHERE user_id = ?", userId))!;
  if (n >= MAX_COLLECTIONS_PER_USER) throw new RuleError("limit", "You have reached the collection limit.");
  if (await get(db, "SELECT 1 AS ok FROM collections WHERE user_id = ? AND name = ?", userId, name)) throw new RuleError("conflict", TAKEN);
  const id = randomUUID();
  await run(db, "INSERT INTO collections (id, user_id, name, description) VALUES (?, ?, ?, ?)", id, userId, name, description);
  return mustGet(db, userId, id);
}

export async function updateCollection(db: DB, userId: string, id: string, patch: { name?: string | undefined; description?: string | undefined }): Promise<CollectionSummary> {
  const cur = await mustGet(db, userId, id);
  const name = patch.name ?? cur.name;
  if (await get(db, "SELECT 1 AS ok FROM collections WHERE user_id = ? AND name = ? AND id != ?", userId, name, id)) throw new RuleError("conflict", TAKEN);
  await run(db, "UPDATE collections SET name = ?, description = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", name, patch.description ?? cur.description, id);
  return mustGet(db, userId, id);
}

/** Deleting a collection never deletes the papers in it. */
export async function deleteCollection(db: DB, userId: string, id: string): Promise<boolean> {
  return (await run(db, "DELETE FROM collections WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

/** The caller has checked the collection belongs to the user. */
export const listItems = (db: DB, userId: string, id: string): Promise<CollectionItem[]> =>
  all(
    db,
    `SELECT i.document_id AS documentId, d.title, i.position, i.added_at AS addedAt, li.status, li.percent
     FROM collection_items i JOIN documents d ON d.id = i.document_id
     LEFT JOIN library_items li ON li.document_id = i.document_id AND li.user_id = ?
     WHERE i.collection_id = ? ORDER BY i.position`,
    userId, id,
  );

const itemIds = async (db: DB, id: string): Promise<string[]> =>
  (await all<{ document_id: string }>(db, "SELECT document_id FROM collection_items WHERE collection_id = ? ORDER BY position", id)).map((r) => r.document_id);

const positions = (db: DB, id: string, documentIds: string[]) =>
  documentIds.map((d, i) => stmt(db, "UPDATE collection_items SET position = ? WHERE collection_id = ? AND document_id = ?", i, id, d));

/** Add at the end. The caller has checked the user can see the document. Adding twice is harmless. */
export async function addItem(db: DB, userId: string, id: string, documentId: string): Promise<{ added: boolean }> {
  await mustGet(db, userId, id);
  const current = await itemIds(db, id);
  if (current.includes(documentId)) return { added: false };
  if (current.length >= MAX_ITEMS_PER_COLLECTION) throw new RuleError("limit", "That collection is full.");
  await db.batch([
    stmt(
      db,
      `INSERT OR IGNORE INTO collection_items (collection_id, document_id, position)
       SELECT ?, ?, COALESCE(MAX(position), -1) + 1 FROM collection_items WHERE collection_id = ?`,
      id, documentId, id,
    ),
    touch(db, id),
  ]);
  return { added: true };
}

export async function removeItem(db: DB, userId: string, id: string, documentId: string): Promise<boolean> {
  if (!(await getCollection(db, userId, id))) return false;
  const current = await itemIds(db, id);
  if (!current.includes(documentId)) return false;
  // Close the gap so positions stay 0..n-1.
  await db.batch([
    stmt(db, "DELETE FROM collection_items WHERE collection_id = ? AND document_id = ?", id, documentId),
    ...positions(db, id, current.filter((d) => d !== documentId)),
    touch(db, id),
  ]);
  return true;
}

/** The list must be exactly the collection's current items, each once. */
export async function reorder(db: DB, userId: string, id: string, documentIds: string[]): Promise<CollectionItem[]> {
  await mustGet(db, userId, id);
  const current = (await itemIds(db, id)).sort();
  const given = [...documentIds].sort();
  if (current.length !== given.length || current.some((d, i) => d !== given[i])) throw new RuleError("invalid", "Send every item in the collection exactly once.");
  await db.batch([...positions(db, id, documentIds), touch(db, id)]);
  return listItems(db, userId, id);
}

export const collectionsForDocument = (db: DB, userId: string, documentId: string): Promise<Array<{ id: string; name: string }>> =>
  all(db, "SELECT c.id, c.name FROM collections c JOIN collection_items i ON i.collection_id = c.id WHERE c.user_id = ? AND i.document_id = ? ORDER BY c.name COLLATE NOCASE", userId, documentId);
