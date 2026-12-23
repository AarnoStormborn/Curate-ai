import { createHash, randomBytes } from "node:crypto";
import { get, run, type DB } from "./db.js";
import type { AuthUser } from "./env.js";

export const SESSION_COOKIE = "curate_session";
export const SESSION_DAYS = 30;
const DAY_MS = 86_400_000;

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");

/** The raw token is returned once (it goes in the cookie); only its hash is stored. */
export async function createSession(db: DB, userId: string): Promise<{ token: string; expiresAt: string }> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * DAY_MS).toISOString();
  await run(db, "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", hashToken(token), userId, expiresAt);
  return { token, expiresAt };
}

/** Expired sessions are deleted. The expiry slides forward at most once a day. */
export async function resolveSession(db: DB, token: string): Promise<{ user: Omit<AuthUser, "isAdmin">; refreshedUntil?: string } | null> {
  const hash = hashToken(token);
  const row = await get<{ user_id: string; expires_at: string; email: string; name: string; avatar_url: string | null }>(
    db,
    "SELECT s.user_id, s.expires_at, u.email, u.name, u.avatar_url FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?",
    hash,
  );
  if (!row) return null;
  const expires = Date.parse(row.expires_at);
  if (expires <= Date.now()) {
    await run(db, "DELETE FROM sessions WHERE token_hash = ?", hash);
    return null;
  }
  const user = { id: row.user_id, email: row.email, name: row.name, avatarUrl: row.avatar_url };
  const wanted = Date.now() + SESSION_DAYS * DAY_MS;
  if (wanted - expires <= DAY_MS) return { user };
  const refreshedUntil = new Date(wanted).toISOString();
  await run(db, "UPDATE sessions SET expires_at = ? WHERE token_hash = ?", refreshedUntil, hash);
  return { user, refreshedUntil };
}

export const deleteSession = (db: DB, token: string): Promise<number> => run(db, "DELETE FROM sessions WHERE token_hash = ?", hashToken(token));
