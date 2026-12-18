import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";

export const SESSION_COOKIE = "curate_session";
const DAY_MS = 86_400_000;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

/** Create a session. The raw token is returned once (it goes in the cookie); only its hash is stored. */
export function createSession(
  db: Database.Database,
  userId: string,
  days: number,
): { token: string; expiresAt: string } {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + days * DAY_MS).toISOString();
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    hashToken(token),
    userId,
    expiresAt,
  );
  return { token, expiresAt };
}

interface SessionRow {
  user_id: string;
  expires_at: string;
  email: string;
  name: string;
  avatar_url: string | null;
}

/**
 * Look up a session by raw token. Expired sessions are deleted. The expiry slides forward
 * (at most once a day) so active users stay signed in; `refreshedUntil` is set when it did.
 */
export function resolveSession(
  db: Database.Database,
  token: string,
  days: number,
): { user: Omit<AuthUser, "isAdmin">; refreshedUntil?: string } | null {
  const hash = hashToken(token);
  const row = db
    .prepare(
      `SELECT s.user_id, s.expires_at, u.email, u.name, u.avatar_url
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .get(hash) as SessionRow | undefined;
  if (!row) return null;
  const expires = Date.parse(row.expires_at);
  if (expires <= Date.now()) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
    return null;
  }
  const user = { id: row.user_id, email: row.email, name: row.name, avatarUrl: row.avatar_url };
  const wanted = Date.now() + days * DAY_MS;
  if (wanted - expires > DAY_MS) {
    const refreshedUntil = new Date(wanted).toISOString();
    db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(refreshedUntil, hash);
    return { user, refreshedUntil };
  }
  return { user };
}

export function deleteSession(db: Database.Database, token: string): void {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}
