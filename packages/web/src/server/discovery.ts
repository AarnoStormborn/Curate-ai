import { createHash } from "node:crypto";
import type { DiscoverResponse, DiscoveryProvider, DiscoveryResult, UrlImportResult } from "@curate-ai/shared";
import { arxivAbsUrl, arxivPdfUrl, parseArxivId, searchArxiv } from "./arxiv.js";
import { get, run, stmt, type DB } from "./db.js";
import { MAX_DOCS_PER_USER, addDocument, countOwned } from "./documents.js";
import { UserFacingError } from "./errors.js";
import { arxivGate } from "./gate.js";
import { getOpenAlexWork, searchOpenAlex, toResult, type OpenAlexWork } from "./openalex.js";
import { SafeFetchError, safeFetch } from "./safe-fetch.js";
import { findSourceForUrl } from "./sources.js";
import { importUrl } from "./url-import.js";

const SEARCH_TTL = 24 * 3_600_000;
const WORK_TTL = 7 * 24 * 3_600_000;
const MAX_CACHE = 5000;
export const MAX_DISCOVER_PER_PROVIDER = 20;

export class DiscoveryUnavailable extends Error {}

/** A hash, so what people searched for is not stored in readable form. */
const cacheKey = (...parts: string[]): string => createHash("sha256").update(parts.join("\u0000")).digest("hex");

/** Only successful results are cached. The cache holds public data only and is shared. */
async function cached<T>(db: DB, key: string, ttlMs: number, compute: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = await get<{ body: string }>(db, "SELECT body FROM external_cache WHERE key = ? AND expires_at > ?", key, now);
  if (hit) return JSON.parse(hit.body) as T;
  const value = await compute();
  await db.batch([
    stmt(db, "INSERT OR REPLACE INTO external_cache (key, body, expires_at) VALUES (?, ?, ?)", key, JSON.stringify(value), now + ttlMs),
    stmt(db, "DELETE FROM external_cache WHERE expires_at <= ?", now),
  ]);
  await run(db, "DELETE FROM external_cache WHERE key IN (SELECT key FROM external_cache ORDER BY expires_at DESC LIMIT -1 OFFSET ?)", MAX_CACHE);
  return value;
}

const PROVIDER_NAME: Record<DiscoveryProvider, string> = { openalex: "OpenAlex", arxiv: "arXiv" };
const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The viewer's copy of each result, if they already imported it. Only their own documents are looked at. */
async function savedIds(db: DB, userId: string, results: Array<Omit<DiscoveryResult, "savedDocumentId">>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const r of results) {
    const row = await get<{ id: string }>(
      db,
      "SELECT id FROM documents WHERE owner_id = ? AND (json_extract(metadata, '$.openalexId') = ? OR json_extract(metadata, '$.arxivId') = ? OR url = ?) LIMIT 1",
      userId, r.provider === "openalex" ? r.externalId : null, r.provider === "arxiv" ? r.externalId : null, r.url,
    );
    if (row) out.set(`${r.provider}:${r.externalId}`, row.id);
  }
  return out;
}

/**
 * Search OpenAlex and arXiv together. One provider failing does not hide the other's results.
 * Responses are cached for a day, shared between users (they are public data keyed by a hash).
 */
export async function discover(
  db: DB,
  mailto: string,
  userId: string,
  query: string,
  opts: { providers: DiscoveryProvider[]; limit: number },
): Promise<DiscoverResponse> {
  const limit = Math.min(opts.limit, MAX_DISCOVER_PER_PROVIDER);
  const q = query.trim().replace(/\s+/g, " ");
  const errors: DiscoverResponse["errors"] = [];

  const jobs = opts.providers.map(async (provider): Promise<Array<Omit<DiscoveryResult, "savedDocumentId">>> => {
    try {
      return await cached(db, cacheKey("search", provider, norm(q), String(limit)), SEARCH_TTL, async () => {
        if (provider === "openalex") return (await searchOpenAlex(q, limit, safeFetch, mailto)).map(toResult);
        return (await arxivGate(() => searchArxiv(q, limit, safeFetch))).map((p) => ({
          provider: "arxiv" as const, externalId: p.id, title: p.title, authors: p.authors,
          year: p.publishedAt ? Number(p.publishedAt.slice(0, 4)) : null, abstract: p.abstract.slice(0, 6000),
          url: arxivAbsUrl(p.id), pdfUrl: arxivPdfUrl(p.id), openAccess: true, citedBy: null, venue: "arXiv",
        }));
      });
    } catch {
      errors.push({ provider, message: `${PROVIDER_NAME[provider]} is not responding right now.` });
      return [];
    }
  });
  const lists = await Promise.all(jobs);
  if (errors.length === opts.providers.length) throw new DiscoveryUnavailable("Search is unavailable right now. Please try again shortly.");

  // The same paper often appears in both. Keep the OpenAlex record (it has citations and references).
  const seen = new Set<string>();
  const merged = lists.flat().sort((a, b) => (a.provider === b.provider ? 0 : a.provider === "openalex" ? -1 : 1)).filter((r) => {
    const k = `${norm(r.title)}|${r.year ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const saved = await savedIds(db, userId, merged);
  return { results: merged.map((r) => ({ ...r, savedDocumentId: saved.get(`${r.provider}:${r.externalId}`) ?? null })), errors };
}

function describeError(e: unknown): UserFacingError {
  if (e instanceof SafeFetchError || e instanceof SyntaxError) return new UserFacingError("The paper could not be fetched right now. Please try again.");
  return new UserFacingError("We could not import that paper.");
}

/**
 * Import a search result as a private document. The record is fetched again from the provider by id,
 * never taken from the client, so a request cannot make us store text the provider did not send.
 * Title and abstract only: the full text is not stored, and the PDF is only ever linked.
 */
export async function importDiscovery(
  db: DB,
  mailto: string,
  userId: string,
  input: { provider: DiscoveryProvider; externalId: string },
): Promise<UrlImportResult> {
  if (input.provider === "arxiv") {
    const id = parseArxivId(`arXiv:${input.externalId}`);
    if (!id) throw new UserFacingError("That is not a valid arXiv id.");
    return importUrl(db, userId, { url: arxivAbsUrl(id) });
  }

  const dup = await get<{ id: string; title: string }>(db, "SELECT id, title FROM documents WHERE owner_id = ? AND json_extract(metadata, '$.openalexId') = ? LIMIT 1", userId, input.externalId);
  if (dup) return { documentId: dup.id, title: dup.title, status: "duplicate" };
  if ((await countOwned(db, userId)) >= MAX_DOCS_PER_USER) throw new UserFacingError(`You have reached the limit of ${MAX_DOCS_PER_USER} documents.`);

  let work: OpenAlexWork | null;
  try {
    work = await cached(db, cacheKey("work", input.externalId), WORK_TTL, async () => {
      const w = await getOpenAlexWork(input.externalId, safeFetch, mailto);
      if (!w) throw new UserFacingError("OpenAlex has no paper with that id.");
      return w;
    });
  } catch (e) {
    throw e instanceof UserFacingError ? e : describeError(e);
  }
  if (!work) throw new UserFacingError("OpenAlex has no paper with that id.");

  const existing = await get<{ id: string; title: string }>(db, "SELECT id, title FROM documents WHERE url = ? AND owner_id = ?", work.url, userId);
  if (existing) return { documentId: existing.id, title: existing.title, status: "duplicate" };
  const hasText = work.abstract.length > 0;
  const source = await findSourceForUrl(db, userId, work.url);
  try {
    const result = await addDocument(
      db,
      {
        title: work.title, url: work.url, source: work.venue ?? "OpenAlex", sourceType: "manual",
        summary: work.abstract.slice(0, 600) || null,
        content: [work.title, work.abstract].filter(Boolean).join("\n\n"),
        tags: [],
        metadata: {
          kind: "paper", openalexId: work.id, doi: work.doi, authors: work.authors, openAccess: work.openAccess, citedBy: work.citedBy,
          ...(work.pdfUrl ? { pdfUrl: work.pdfUrl } : {}), references: work.references, ...(hasText ? {} : { linkOnly: true }),
        },
        publishedAt: work.publishedAt,
      },
      userId,
      source?.id ?? null,
    );
    return { documentId: result.documentId, title: work.title, status: hasText ? "indexed" : "link_only" };
  } catch (e) {
    throw describeError(e);
  }
}
