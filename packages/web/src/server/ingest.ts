import { randomUUID } from "node:crypto";
import { all, run } from "./db.js";
import { addDocument } from "./documents.js";
import type { Env, QueueMessage } from "./env.js";
import { fetchArxiv } from "./feeds/arxiv.js";
import { ARXIV, RSS_FEEDS, SUBREDDITS } from "./feeds/config.js";
import { fetchSubreddit } from "./feeds/reddit.js";
import { parseFeed } from "./feeds/rss.js";
import { normalizeUrl, toDocumentInput, type RawItem } from "./feeds/types.js";
import { SEED_DOCUMENTS } from "./seed-corpus.js";
import { requestIndex } from "./vectors.js";

export type FeedKind = "arxiv" | "rss" | "reddit";
const MAX_PER_FEED = 50;

/** One queue message per feed, so each stays within a Worker's limits and fails on its own. */
export const feedKeys = (kinds: string[] = ["arxiv", "rss", "reddit"]): string[] => [
  ...(kinds.includes("arxiv") && ARXIV.enabled ? ["arxiv"] : []),
  ...(kinds.includes("rss") ? RSS_FEEDS.map((f) => `rss:${f.name}`) : []),
  ...(kinds.includes("reddit") ? SUBREDDITS.map((s) => `reddit:${s.subreddit}`) : []),
];

const timed: typeof fetch = (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(20_000) });

async function fetchFeed(key: string): Promise<{ items: RawItem[]; error?: string }> {
  const [kind, name] = [key.split(":")[0], key.slice(key.indexOf(":") + 1)];
  if (kind === "arxiv") return fetchArxiv(ARXIV, ARXIV.maxResults, ARXIV.daysLookback, timed);
  if (kind === "reddit") {
    const s = SUBREDDITS.find((x) => x.subreddit === name);
    return s ? fetchSubreddit(s.subreddit, s.name, s.sort, s.limit, timed) : { items: [], error: "unknown feed" };
  }
  const feed = RSS_FEEDS.find((f) => f.name === name);
  if (!feed) return { items: [], error: "unknown feed" };
  const res = await timed(feed.url, { headers: { "User-Agent": "CurateAI/0.2 (research curation)" } });
  if (!res.ok) return { items: [], error: `RSS HTTP ${res.status}` };
  return { items: parseFeed(await res.text(), feed.url, feed.name, feed.category) };
}

async function addPublic(env: Env, items: Array<Parameters<typeof addDocument>[1]>): Promise<number> {
  let added = 0;
  for (const item of items) {
    const out = await addDocument(env.DB, item, null);
    if (out.skipped) continue;
    added++;
    await requestIndex(env, out.documentId);
  }
  return added;
}

/** Fetch one feed into the public corpus and record the run. Never throws for a feed that is down. */
export async function ingestFeed(env: Env, key: string): Promise<void> {
  const id = randomUUID();
  const started = Date.now();
  await run(env.DB, "INSERT INTO ingest_runs (id, source, status) VALUES (?, ?, 'running')", id, key);
  let fetched = 0;
  let added = 0;
  let error: string | null = null;
  try {
    const out = await fetchFeed(key);
    error = out.error ?? null;
    const items = out.items.slice(0, MAX_PER_FEED);
    fetched = items.length;
    added = await addPublic(env, items.map((i) => toDocumentInput({ ...i, url: normalizeUrl(i.url) })));
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await run(
    env.DB,
    `UPDATE ingest_runs SET status = ?, items_fetched = ?, items_indexed = ?, duration_ms = ?, error = ?,
       completed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    error && !fetched ? "failed" : "completed", fetched, added, Date.now() - started, error, id,
  );
}

export const seed = (env: Env): Promise<number> => addPublic(env, SEED_DOCUMENTS);

export async function queueFeeds(env: Env, kinds?: string[]): Promise<number> {
  const keys = feedKeys(kinds);
  await env.JOBS.sendBatch(keys.map((feed): { body: QueueMessage } => ({ body: { feed } })));
  return keys.length;
}

/** Documents without vectors: new seed rows, or an indexing run that failed. */
export async function queueUnindexed(env: Env): Promise<number> {
  const rows = await all<{ id: string }>(env.DB, "SELECT id FROM documents WHERE id NOT IN (SELECT document_id FROM document_vectors) AND trim(content) != '' LIMIT 100");
  for (const r of rows) await requestIndex(env, r.id);
  return rows.length;
}
