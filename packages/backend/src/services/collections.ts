import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { CollectionItem, CollectionSummary } from "@curate-ai/shared";

export class CollectionError extends Error {
  constructor(
    public readonly code: "invalid" | "not_found" | "conflict" | "limit",
    message: string,
  ) {
    super(message);
    this.name = "CollectionError";
  }
}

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

const touch = (db: Database.Database, id: string): void => {
  db.prepare("UPDATE collections SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(id);
};

export function listCollections(db: Database.Database, userId: string): CollectionSummary[] {
  return (db.prepare(`${SELECT} WHERE c.user_id = ? ORDER BY c.name COLLATE NOCASE`).all(userId) as Row[]).map(toSummary);
}

export function getCollection(db: Database.Database, userId: string, id: string): CollectionSummary | null {
  const r = db.prepare(`${SELECT} WHERE c.user_id = ? AND c.id = ?`).get(userId, id) as Row | undefined;
  return r ? toSummary(r) : null;
}

export function createCollection(db: Database.Database, userId: string, name: string, description = ""): CollectionSummary {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM collections WHERE user_id = ?").get(userId) as { n: number };
  if (n >= MAX_COLLECTIONS_PER_USER) throw new CollectionError("limit", "You have reached the collection limit.");
  if (db.prepare("SELECT 1 FROM collections WHERE user_id = ? AND name = ?").get(userId, name)) throw new CollectionError("conflict", "You already have a collection with that name.");
  const id = randomUUID();
  db.prepare("INSERT INTO collections (id, user_id, name, description) VALUES (?, ?, ?, ?)").run(id, userId, name, description);
  return getCollection(db, userId, id)!;
}

export function updateCollection(db: Database.Database, userId: string, id: string, patch: { name?: string | undefined; description?: string | undefined }): CollectionSummary {
  const cur = getCollection(db, userId, id);
  if (!cur) throw new CollectionError("not_found", "No such collection.");
  const name = patch.name ?? cur.name;
  if (db.prepare("SELECT 1 FROM collections WHERE user_id = ? AND name = ? AND id != ?").get(userId, name, id)) throw new CollectionError("conflict", "You already have a collection with that name.");
  db.prepare("UPDATE collections SET name = ?, description = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(name, patch.description ?? cur.description, id);
  return getCollection(db, userId, id)!;
}

/** Deleting a collection never deletes the papers in it. */
export function deleteCollection(db: Database.Database, userId: string, id: string): boolean {
  return db.prepare("DELETE FROM collections WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

export function listItems(db: Database.Database, userId: string, id: string): CollectionItem[] | null {
  if (!getCollection(db, userId, id)) return null;
  return (db
    .prepare(
      `SELECT i.document_id AS documentId, d.title, i.position, i.added_at AS addedAt, li.status, li.percent
       FROM collection_items i JOIN documents d ON d.id = i.document_id
       LEFT JOIN library_items li ON li.document_id = i.document_id AND li.user_id = ?
       WHERE i.collection_id = ? ORDER BY i.position`,
    )
    .all(userId, id) as CollectionItem[]);
}

/** Add a document at the end. The caller has already checked the user can see it. Adding twice is harmless. */
export function addItem(db: Database.Database, userId: string, id: string, documentId: string): { added: boolean } {
  return db.transaction(() => {
    if (!getCollection(db, userId, id)) throw new CollectionError("not_found", "No such collection.");
    if (db.prepare("SELECT 1 FROM collection_items WHERE collection_id = ? AND document_id = ?").get(id, documentId)) return { added: false };
    const { n, top } = db.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS top FROM collection_items WHERE collection_id = ?").get(id) as { n: number; top: number };
    if (n >= MAX_ITEMS_PER_COLLECTION) throw new CollectionError("limit", "That collection is full.");
    db.prepare("INSERT INTO collection_items (collection_id, document_id, position) VALUES (?, ?, ?)").run(id, documentId, top + 1);
    touch(db, id);
    return { added: true };
  })();
}

export function removeItem(db: Database.Database, userId: string, id: string, documentId: string): boolean {
  return db.transaction(() => {
    if (!getCollection(db, userId, id)) return false;
    const gone = db.prepare("DELETE FROM collection_items WHERE collection_id = ? AND document_id = ?").run(id, documentId).changes > 0;
    if (gone) {
      // Close the gap so positions stay 0..n-1.
      const rest = db.prepare("SELECT document_id FROM collection_items WHERE collection_id = ? ORDER BY position").all(id) as Array<{ document_id: string }>;
      const set = db.prepare("UPDATE collection_items SET position = ? WHERE collection_id = ? AND document_id = ?");
      rest.forEach((r, i) => set.run(i, id, r.document_id));
      touch(db, id);
    }
    return gone;
  })();
}

/** Put the items in a new order. The list must be exactly the collection's current items, each once. */
export function reorder(db: Database.Database, userId: string, id: string, documentIds: string[]): CollectionItem[] {
  return db.transaction(() => {
    if (!getCollection(db, userId, id)) throw new CollectionError("not_found", "No such collection.");
    const current = (db.prepare("SELECT document_id FROM collection_items WHERE collection_id = ?").all(id) as Array<{ document_id: string }>).map((r) => r.document_id).sort();
    const given = [...documentIds].sort();
    if (current.length !== given.length || current.some((d, i) => d !== given[i])) throw new CollectionError("invalid", "Send every item in the collection exactly once.");
    const set = db.prepare("UPDATE collection_items SET position = ? WHERE collection_id = ? AND document_id = ?");
    documentIds.forEach((d, i) => set.run(i, id, d));
    touch(db, id);
    return listItems(db, userId, id)!;
  })();
}

export function collectionsForDocument(db: Database.Database, userId: string, documentId: string): Array<{ id: string; name: string }> {
  return db
    .prepare("SELECT c.id, c.name FROM collections c JOIN collection_items i ON i.collection_id = c.id WHERE c.user_id = ? AND i.document_id = ? ORDER BY c.name COLLATE NOCASE")
    .all(userId, documentId) as Array<{ id: string; name: string }>;
}
