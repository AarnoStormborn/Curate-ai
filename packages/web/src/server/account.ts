import { all, get, stmt, type DB } from "./db.js";
import type { Env } from "./env.js";
import { removeVectors } from "./vectors.js";

/** Everything we hold about a user. Grows as per-user tables are added. */
export async function exportUser(db: DB, userId: string): Promise<Record<string, unknown>> {
  return {
    user: await get(db, "SELECT id, email, name, avatar_url, created_at FROM users WHERE id = ?", userId),
    identities: await all(db, "SELECT provider FROM identities WHERE user_id = ?", userId),
    sessions: await all(db, "SELECT created_at, expires_at FROM sessions WHERE user_id = ?", userId),
    documents: await all(db, "SELECT id, title, url, source, summary, content, tags, created_at FROM documents WHERE owner_id = ?", userId),
    sources: await all(db, "SELECT name, homepage_url, type, is_paid, access_via, cost_amount, cost_currency, billing_period, renews_on, notes FROM sources WHERE user_id = ?", userId),
    library: await all(db, "SELECT document_id, saved_at, status, percent, last_position, seconds_read, started_at, finished_at, last_read_at FROM library_items WHERE user_id = ?", userId),
    files: await all(db, "SELECT id, document_id, bytes, mime, original_name, created_at FROM files WHERE user_id = ?", userId),
    annotations: await all(db, "SELECT id, document_id, parent_id, kind, color, body_md, anchor_json, created_at, updated_at FROM annotations WHERE user_id = ?", userId),
    tags: await all(db, "SELECT t.name, g.target_id AS document_id FROM tags t LEFT JOIN taggings g ON g.tag_id = t.id WHERE t.user_id = ?", userId),
    links: await all(db, "SELECT from_id, to_id, label, created_at FROM links WHERE user_id = ?", userId),
    collections: await all(db, "SELECT c.name, c.description, i.document_id, i.position FROM collections c LEFT JOIN collection_items i ON i.collection_id = c.id WHERE c.user_id = ? ORDER BY c.name, i.position", userId),
  };
}

/** Delete an account and everything it owns, including its stored files. */
export async function deleteUser(env: Env, userId: string): Promise<void> {
  const db = env.DB;
  const keys = (await all<{ storage_key: string }>(db, "SELECT storage_key FROM files WHERE user_id = ?", userId)).map((r) => r.storage_key);
  const owned = await all<{ id: string }>(db, "SELECT id FROM documents WHERE owner_id = ?", userId);
  await removeVectors(env, owned.map((d) => d.id));
  // The keyword index does not cascade; everything else follows the user row.
  await db.batch([
    stmt(db, "DELETE FROM documents_fts WHERE rowid IN (SELECT rowid FROM documents WHERE owner_id = ?)", userId),
    stmt(db, "DELETE FROM documents WHERE owner_id = ?", userId),
    stmt(db, "DELETE FROM users WHERE id = ?", userId),
  ]);
  // R2 takes at most 1000 keys per call.
  for (let i = 0; i < keys.length; i += 1000) await env.FILES.delete(keys.slice(i, i + 1000));
}
