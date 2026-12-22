import { randomUUID } from "node:crypto";
import { get, run, stmt, type DB } from "./db.js";

export interface Profile {
  provider: string;
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export const parseEmails = (list: string): string[] => list.split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);

/**
 * Accounts are matched on (provider, subject), never on email, so a reused email cannot take one over.
 * With an allowlist set, only those emails may create a new account.
 */
export async function findOrCreateUser(db: DB, p: Profile, allowlist: string): Promise<string | null> {
  const found = await get<{ user_id: string }>(db, "SELECT user_id FROM identities WHERE provider = ? AND subject = ?", p.provider, p.subject);
  if (found) {
    await run(db, "UPDATE users SET email = ?, name = ?, avatar_url = ? WHERE id = ?", p.email, p.name, p.avatarUrl, found.user_id);
    return found.user_id;
  }
  const allowed = parseEmails(allowlist);
  if (allowed.length > 0 && !allowed.includes(p.email.toLowerCase())) return null;
  const id = randomUUID();
  await db.batch([
    stmt(db, "INSERT INTO users (id, email, name, avatar_url) VALUES (?, ?, ?, ?)", id, p.email, p.name, p.avatarUrl),
    stmt(db, "INSERT INTO identities (user_id, provider, subject) VALUES (?, ?, ?)", id, p.provider, p.subject),
  ]);
  return id;
}
