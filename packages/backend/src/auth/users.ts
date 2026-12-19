import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { deleteOwnedDocuments } from "../db/repo.js";

export interface Profile {
  provider: string;
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export const parseEmails = (list: string): string[] =>
  list.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

export const isAdminEmail = (email: string, adminEmails: string): boolean =>
  parseEmails(adminEmails).includes(email.toLowerCase());

/**
 * Find the user for a verified identity, or create one. Accounts are matched on
 * (provider, subject) only, never on email, so a changed or reused email cannot take over an account.
 * When an allowlist is set, only those emails may create a new account (existing users are unaffected).
 */
export function findOrCreateUser(
  db: Database.Database,
  profile: Profile,
  signupAllowlist: string,
): { userId: string; created: boolean } | { denied: true } {
  const found = db
    .prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?")
    .get(profile.provider, profile.subject) as { user_id: string } | undefined;
  if (found) {
    db.prepare("UPDATE users SET email = ?, name = ?, avatar_url = ? WHERE id = ?").run(
      profile.email,
      profile.name,
      profile.avatarUrl,
      found.user_id,
    );
    return { userId: found.user_id, created: false };
  }
  const allowed = parseEmails(signupAllowlist);
  if (allowed.length > 0 && !allowed.includes(profile.email.toLowerCase())) return { denied: true };

  const userId = randomUUID();
  db.transaction(() => {
    db.prepare("INSERT INTO users (id, email, name, avatar_url) VALUES (?, ?, ?, ?)").run(
      userId,
      profile.email,
      profile.name,
      profile.avatarUrl,
    );
    db.prepare("INSERT INTO identities (user_id, provider, subject) VALUES (?, ?, ?)").run(
      userId,
      profile.provider,
      profile.subject,
    );
  })();
  return { userId, created: true };
}

/**
 * Delete an account and everything it owns. Documents go first, through the repository, because
 * their rows in the FTS and vector indexes are not covered by foreign-key cascades.
 */
export function deleteUser(db: Database.Database, userId: string): void {
  db.transaction(() => {
    deleteOwnedDocuments(db, userId);
    db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  })();
}

/** Everything we hold about a user. Grows as per-user tables are added. */
export function exportUser(db: Database.Database, userId: string): Record<string, unknown> {
  const user = db.prepare("SELECT id, email, name, avatar_url, created_at FROM users WHERE id = ?").get(userId);
  const identities = db.prepare("SELECT provider FROM identities WHERE user_id = ?").all(userId);
  const sessions = db.prepare("SELECT created_at, expires_at FROM sessions WHERE user_id = ?").all(userId);
  const documents = db
    .prepare("SELECT id, title, url, source, summary, content, tags, created_at FROM documents WHERE owner_id = ?")
    .all(userId);
  const sources = db
    .prepare("SELECT name, homepage_url, type, is_paid, access_via, cost_amount, cost_currency, billing_period, renews_on, notes FROM sources WHERE user_id = ?")
    .all(userId);
  const library = db
    .prepare("SELECT document_id, saved_at, status, percent, last_position, seconds_read, started_at, finished_at, last_read_at FROM library_items WHERE user_id = ?")
    .all(userId);
  const files = db.prepare("SELECT id, document_id, bytes, mime, original_name, created_at FROM files WHERE user_id = ?").all(userId);
  const annotations = db
    .prepare("SELECT id, document_id, parent_id, kind, color, body_md, anchor_json, created_at, updated_at FROM annotations WHERE user_id = ?")
    .all(userId);
  const tags = db
    .prepare("SELECT t.name, g.target_id AS document_id FROM tags t LEFT JOIN taggings g ON g.tag_id = t.id WHERE t.user_id = ?")
    .all(userId);
  const links = db.prepare("SELECT from_id, to_id, label, created_at FROM links WHERE user_id = ?").all(userId);
  const collections = db
    .prepare("SELECT c.name, c.description, i.document_id, i.position FROM collections c LEFT JOIN collection_items i ON i.collection_id = c.id WHERE c.user_id = ? ORDER BY c.name, i.position")
    .all(userId);
  return { user, identities, sessions, documents, sources, library, files, annotations, tags, links, collections };
}
