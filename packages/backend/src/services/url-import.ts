import type Database from "better-sqlite3";
import type { DocumentInput, UrlImportResult } from "@curate-ai/shared";
import type { Embedder } from "../embeddings/types.js";
import { arxivAbsUrl, arxivPdfUrl, lookupArxiv, parseArxivId } from "../ingestion/arxiv-lookup.js";
import { extractPage } from "../ingestion/extract.js";
import { countOwnedDocuments, getDocumentByUrl } from "../db/repo.js";
import { findSourceForUrl } from "../db/sources.js";
import { checkUrl, SafeFetchError, type SafeFetch } from "../net/safe-fetch.js";
import { indexDocument } from "../retrieval/indexer.js";
import { UserFacingError } from "./jobs.js";

export interface UrlImportDeps {
  db: Database.Database;
  embedder: Embedder;
  safeFetch: SafeFetch;
  maxDocsPerUser: number;
  /** Serialises calls to arXiv (its terms ask for one request per 3 seconds). */
  arxivGate: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** A tiny queue that spaces calls at least `intervalMs` apart. */
export function createGate(intervalMs: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  let last = 0;
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      const wait = last + intervalMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return fn();
    });
    tail = run.catch(() => undefined);
    return run;
  };
}

const TRACKING = /^(utm_|fbclid$|gclid$|mc_eid$|mc_cid$|igshid$|ref$|ref_src$)/i;
const MIN_TEXT = 200;

/** One spelling per page: lowercase host, no fragment, no tracking parameters, no trailing slash. */
export function canonicalizeUrl(raw: string): string {
  const u = new URL(raw);
  u.hash = "";
  u.hostname = u.hostname.toLowerCase();
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "") || "/";
  return u.toString();
}

const DOI = /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+)$/i;
/** A DOI in a doi.org link, a `doi:` reference or on its own. */
export function parseDoi(input: string): string | null {
  const m = DOI.exec(input.trim());
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return m[1]!;
  }
}

function titleFromUrl(url: string): string {
  const u = new URL(url);
  const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[-_]+/g, " ").trim();
  return (last ? `${u.hostname.replace(/^www\./, "")} · ${last}` : u.hostname.replace(/^www\./, "")).slice(0, 300);
}

/** Convert a fetch failure into a message for the user; refuse rather than save when the address itself is the problem. */
const userError = (e: unknown): UserFacingError =>
  e instanceof SafeFetchError ? new UserFacingError(e.message) : new UserFacingError("We could not import that link.");

/**
 * Turn a link into a private document for `userId`.
 *  - arXiv links resolve through the arXiv API (title, abstract, authors). The PDF is not fetched or stored.
 *  - Other pages are fetched with `safeFetch`, reduced to readable text, chunked and embedded.
 *  - Pages that are blocked, paywalled, script-only or PDFs are saved as links the user can title and annotate.
 *  - Addresses that are not allowed, and sites that are down, fail the job so nothing misleading is saved.
 */
export async function importUrl(
  deps: UrlImportDeps,
  userId: string,
  input: { url: string; title?: string },
): Promise<UrlImportResult> {
  const { db, embedder, safeFetch } = deps;
  const arxivId = parseArxivId(input.url);
  const doi = arxivId ? null : parseDoi(input.url);
  let canonical: string;
  try {
    canonical = arxivId ? arxivAbsUrl(arxivId) : doi ? `https://doi.org/${doi}` : canonicalizeUrl(/^[a-z][a-z0-9+.-]*:/i.test(input.url) ? input.url : `https://${input.url}`);
  } catch {
    throw new UserFacingError("That is not a valid URL.");
  }
  // Validate here too, before touching the database or the network: scheme, credentials, port, localhost.
  try {
    checkUrl(canonical);
  } catch (e) {
    throw userError(e);
  }

  const existing = getDocumentByUrl(db, canonical, userId);
  if (existing) return { documentId: existing.id, title: existing.title, status: "duplicate" };
  if (countOwnedDocuments(db, userId) >= deps.maxDocsPerUser) {
    throw new UserFacingError(`You have reached the limit of ${deps.maxDocsPerUser} documents.`);
  }

  let doc: DocumentInput;
  let reason: UrlImportResult["reason"];

  if (arxivId) {
    let paper = null;
    try {
      paper = await deps.arxivGate(() => lookupArxiv(arxivId, safeFetch));
    } catch (e) {
      if (e instanceof SafeFetchError && (e.code === "bad_url" || e.code === "blocked_address")) throw userError(e);
    }
    if (paper) {
      doc = {
        title: paper.title, url: canonical, source: "arXiv", sourceType: "manual", summary: paper.abstract.slice(0, 600) || null,
        // Metadata and abstract only: arXiv's terms restrict redistributing full text.
        content: [paper.title, paper.abstract].filter(Boolean).join("\n\n"),
        tags: paper.categories.slice(0, 5),
        metadata: { kind: "paper", arxivId, authors: paper.authors, pdfUrl: arxivPdfUrl(arxivId) },
        publishedAt: paper.publishedAt,
      };
    } else {
      reason = "arxiv_lookup_failed";
      const title = input.title ?? `arXiv:${arxivId}`;
      doc = linkOnly(title, canonical, "arXiv", { kind: "paper", arxivId, pdfUrl: arxivPdfUrl(arxivId) });
    }
  } else {
    let fetched;
    try {
      fetched = await safeFetch(canonical, { maxBytes: 5_000_000, expect: "html" });
    } catch (e) {
      if (e instanceof SafeFetchError) {
        if (e.code === "bad_content_type" && /pdf/i.test(e.contentType ?? "")) {
          reason = "pdf";
          doc = linkOnly(input.title ?? titleFromUrl(canonical), canonical, new URL(canonical).hostname, { kind: "paper", pdfUrl: canonical });
          return await save(deps, userId, doc, canonical, reason);
        }
        // Paywalls and bot walls answer 401/402/403/429/451: keep the link so the user can still annotate it.
        if (e.code === "http_status" && [401, 402, 403, 429, 451].includes(e.status ?? 0)) {
          reason = "blocked";
          doc = linkOnly(input.title ?? titleFromUrl(canonical), canonical, new URL(canonical).hostname, doi ? { doi } : {});
          return await save(deps, userId, doc, canonical, reason);
        }
      }
      throw userError(e);
    }
    const page = extractPage(fetched.body.toString("utf8"));
    const host = new URL(fetched.url).hostname.replace(/^www\./, "");
    if (page.text.length >= MIN_TEXT) {
      doc = {
        title: input.title ?? (page.title || titleFromUrl(canonical)), url: canonical, source: host, sourceType: "manual",
        summary: page.excerpt, content: page.text, tags: [], metadata: { kind: "webpage", ...(doi ? { doi } : {}), finalUrl: fetched.url },
        publishedAt: page.publishedAt,
      };
    } else {
      reason = "no_text";
      doc = linkOnly(input.title ?? (page.title || titleFromUrl(canonical)), canonical, host, doi ? { doi } : {});
    }
  }
  return save(deps, userId, doc, canonical, reason);
}

/** A saved link has no body, so the title is its searchable text. */
function linkOnly(title: string, url: string, source: string, metadata: Record<string, unknown>): DocumentInput {
  return { title, url, source, sourceType: "manual", summary: null, content: title, tags: [], metadata: { ...metadata, linkOnly: true }, publishedAt: null };
}

async function save(
  deps: UrlImportDeps,
  userId: string,
  doc: DocumentInput,
  canonical: string,
  reason: UrlImportResult["reason"],
): Promise<UrlImportResult> {
  // Tag with one of the user's own sources (a journal they pay for, say) when the host matches.
  const source = findSourceForUrl(deps.db, userId, canonical);
  const withSource = source ? { ...doc, source: source.name } : doc;
  const r = await indexDocument(deps.db, deps.embedder, withSource, userId, source?.id ?? null);
  if (r.skipped) return { documentId: r.documentId, title: doc.title, status: "duplicate" };
  const linkOnlyDoc = (doc.metadata as { linkOnly?: boolean }).linkOnly === true;
  return { documentId: r.documentId, title: doc.title, status: linkOnlyDoc ? "link_only" : "indexed", ...(reason ? { reason } : {}) };
}
