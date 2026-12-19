import { createHash } from "node:crypto";
import type Database from "better-sqlite3";

const MAX_ENTRIES = 5000;

/** Cache key: a hash, so what people searched for is not stored in readable form. */
export const cacheKey = (...parts: string[]): string => createHash("sha256").update(parts.join("\u0000")).digest("hex");

/**
 * Return the cached value for `key`, or compute and store it. Only successful results are cached, so
 * a provider outage is retried on the next request. The cache holds public data only and is shared.
 */
export async function cached<T>(db: Database.Database, key: string, ttlMs: number, compute: () => Promise<T>, now = Date.now()): Promise<T> {
  const hit = db.prepare("SELECT body FROM external_cache WHERE key = ? AND expires_at > ?").get(key, now) as { body: string } | undefined;
  if (hit) {
    try {
      return JSON.parse(hit.body) as T;
    } catch {
      // A damaged entry is treated as a miss and overwritten below.
    }
  }
  const value = await compute();
  db.prepare("INSERT OR REPLACE INTO external_cache (key, body, expires_at) VALUES (?, ?, ?)").run(key, JSON.stringify(value), now + ttlMs);
  prune(db, now);
  return value;
}

function prune(db: Database.Database, now: number): void {
  db.prepare("DELETE FROM external_cache WHERE expires_at <= ?").run(now);
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM external_cache").get() as { n: number };
  if (n > MAX_ENTRIES) db.prepare("DELETE FROM external_cache WHERE key IN (SELECT key FROM external_cache ORDER BY expires_at LIMIT ?)").run(n - MAX_ENTRIES + 500);
}
