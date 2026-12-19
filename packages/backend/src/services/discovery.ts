import type Database from "better-sqlite3";
import type { DiscoverResponse, DiscoveryProvider, DiscoveryResult, UrlImportResult } from "@curate-ai/shared";
import { cacheKey, cached } from "../discovery/cache.js";
import { getOpenAlexWork, searchOpenAlex, toResult, type OpenAlexWork } from "../discovery/openalex.js";
import { arxivAbsUrl, arxivPdfUrl, parseArxivId, searchArxiv } from "../ingestion/arxiv-lookup.js";
import { countOwnedDocuments, getDocumentByUrl } from "../db/repo.js";
import { findSourceForUrl } from "../db/sources.js";
import { SafeFetchError, type SafeFetch } from "../net/safe-fetch.js";
import { indexDocument } from "../retrieval/indexer.js";
import type { Embedder } from "../embeddings/types.js";
import { UserFacingError } from "./jobs.js";
import { importUrl, type UrlImportDeps } from "./url-import.js";

const SEARCH_TTL = 24 * 3_600_000;
const WORK_TTL = 7 * 24 * 3_600_000;
export const MAX_DISCOVER_PER_PROVIDER = 20;

export interface DiscoveryDeps {
  db: Database.Database;
  embedder: Embedder;
  safeFetch: SafeFetch;
  arxivGate: <T>(fn: () => Promise<T>) => Promise<T>;
  mailto: string;
  maxDocsPerUser: number;
}

export class DiscoveryUnavailable extends Error {}

const PROVIDER_NAME: Record<DiscoveryProvider, string> = { openalex: "OpenAlex", arxiv: "arXiv" };
const norm = (t: string): string => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The id of the viewer's copy of each result, if they already imported it. Only their own documents are looked at. */
function savedIds(db: Database.Database, userId: string, results: Array<Omit<DiscoveryResult, "savedDocumentId">>): Map<string, string> {
  const out = new Map<string, string>();
  const find = db.prepare(
    `SELECT id FROM documents WHERE owner_id = ? AND (json_extract(metadata, '$.openalexId') = ? OR json_extract(metadata, '$.arxivId') = ? OR url = ?) LIMIT 1`,
  );
  for (const r of results) {
    const row = find.get(userId, r.provider === "openalex" ? r.externalId : null, r.provider === "arxiv" ? r.externalId : null, r.url) as { id: string } | undefined;
    if (row) out.set(`${r.provider}:${r.externalId}`, row.id);
  }
  return out;
}

/**
 * Search OpenAlex and arXiv together. One provider failing does not hide the other's results.
 * Responses are cached for a day, shared between users (they are public data keyed by a hash).
 */
export async function discover(
  deps: DiscoveryDeps,
  userId: string,
  query: string,
  opts: { providers: DiscoveryProvider[]; limit: number },
): Promise<DiscoverResponse> {
  const { db, safeFetch } = deps;
  const limit = Math.min(opts.limit, MAX_DISCOVER_PER_PROVIDER);
  const q = query.trim().replace(/\s+/g, " ");
  const errors: DiscoverResponse["errors"] = [];

  const jobs = opts.providers.map(async (provider): Promise<Array<Omit<DiscoveryResult, "savedDocumentId">>> => {
    try {
      return await cached(db, cacheKey("search", provider, norm(q), String(limit)), SEARCH_TTL, async () => {
        if (provider === "openalex") return (await searchOpenAlex(q, limit, safeFetch, deps.mailto)).map(toResult);
        return (await deps.arxivGate(() => searchArxiv(q, limit, safeFetch))).map((p) => ({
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
  const saved = savedIds(db, userId, merged);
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
  deps: DiscoveryDeps & { arxivGate: UrlImportDeps["arxivGate"] },
  userId: string,
  input: { provider: DiscoveryProvider; externalId: string },
): Promise<UrlImportResult> {
  if (input.provider === "arxiv") {
    const id = parseArxivId(`arXiv:${input.externalId}`);
    if (!id) throw new UserFacingError("That is not a valid arXiv id.");
    return importUrl({ db: deps.db, embedder: deps.embedder, safeFetch: deps.safeFetch, maxDocsPerUser: deps.maxDocsPerUser, arxivGate: deps.arxivGate }, userId, { url: arxivAbsUrl(id) });
  }

  const { db } = deps;
  const dup = db.prepare("SELECT id, title FROM documents WHERE owner_id = ? AND json_extract(metadata, '$.openalexId') = ? LIMIT 1").get(userId, input.externalId) as { id: string; title: string } | undefined;
  if (dup) return { documentId: dup.id, title: dup.title, status: "duplicate" };
  if (countOwnedDocuments(db, userId) >= deps.maxDocsPerUser) throw new UserFacingError(`You have reached the limit of ${deps.maxDocsPerUser} documents.`);

  let work: OpenAlexWork | null;
  try {
    work = await cached(db, cacheKey("work", input.externalId), WORK_TTL, async () => {
      const w = await getOpenAlexWork(input.externalId, deps.safeFetch, deps.mailto);
      if (!w) throw new UserFacingError("OpenAlex has no paper with that id.");
      return w;
    });
  } catch (e) {
    throw e instanceof UserFacingError ? e : describeError(e);
  }
  if (!work) throw new UserFacingError("OpenAlex has no paper with that id.");

  const existing = getDocumentByUrl(db, work.url, userId);
  if (existing) return { documentId: existing.id, title: existing.title, status: "duplicate" };
  const hasText = work.abstract.length > 0;
  const source = findSourceForUrl(db, userId, work.url);
  try {
    const result = await indexDocument(
      db, deps.embedder,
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
