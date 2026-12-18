import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export interface FileRow {
  id: string;
  userId: string;
  documentId: string | null;
  sha256: string;
  bytes: number;
  mime: string;
  originalName: string | null;
  storageKey: string;
  createdAt: string;
}

interface Row {
  id: string; user_id: string; document_id: string | null; sha256: string; bytes: number; mime: string;
  original_name: string | null; storage_key: string; created_at: string;
}
const toFile = (r: Row): FileRow => ({
  id: r.id, userId: r.user_id, documentId: r.document_id, sha256: r.sha256, bytes: r.bytes, mime: r.mime,
  originalName: r.original_name, storageKey: r.storage_key, createdAt: r.created_at,
});

export function insertFile(
  db: Database.Database,
  f: { id?: string; userId: string; documentId: string | null; sha256: string; bytes: number; mime: string; originalName: string | null; storageKey: string },
): FileRow {
  const id = f.id ?? randomUUID();
  db.prepare(
    "INSERT INTO files (id, user_id, document_id, sha256, bytes, mime, original_name, storage_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, f.userId, f.documentId, f.sha256, f.bytes, f.mime, f.originalName, f.storageKey);
  return getOwnFile(db, f.userId, id)!;
}

/** Files are private: someone else's file is simply absent. */
export function getOwnFile(db: Database.Database, userId: string, id: string): FileRow | null {
  const r = db.prepare("SELECT * FROM files WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
  return r ? toFile(r) : null;
}

export function getFileForDocument(db: Database.Database, userId: string, documentId: string): FileRow | null {
  const r = db.prepare("SELECT * FROM files WHERE document_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1").get(documentId, userId) as Row | undefined;
  return r ? toFile(r) : null;
}

export function findFileByHash(db: Database.Database, userId: string, sha256: string): FileRow | null {
  const r = db.prepare("SELECT * FROM files WHERE user_id = ? AND sha256 = ? LIMIT 1").get(userId, sha256) as Row | undefined;
  return r ? toFile(r) : null;
}

export function usedBytes(db: Database.Database, userId: string): number {
  return (db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM files WHERE user_id = ?").get(userId) as { n: number }).n;
}

export function deleteFileRow(db: Database.Database, userId: string, id: string): void {
  db.prepare("DELETE FROM files WHERE id = ? AND user_id = ?").run(id, userId);
}

/** Storage keys of every file attached to a document or owned by a user, read before the rows are deleted. */
export function storageKeysForDocument(db: Database.Database, documentId: string): string[] {
  return (db.prepare("SELECT storage_key FROM files WHERE document_id = ?").all(documentId) as Array<{ storage_key: string }>).map((r) => r.storage_key);
}
export function storageKeysForUser(db: Database.Database, userId: string): string[] {
  return (db.prepare("SELECT storage_key FROM files WHERE user_id = ?").all(userId) as Array<{ storage_key: string }>).map((r) => r.storage_key);
}
