import { z } from "zod";
import type { DiscoveryResult } from "@curate-ai/shared";
import { SafeFetchError, type SafeFetch } from "../net/safe-fetch.js";

/** A work as we keep it: what a result shows, plus what an import needs. */
export interface OpenAlexWork {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  publishedAt: string | null;
  abstract: string;
  url: string;
  pdfUrl: string | null;
  openAccess: boolean;
  citedBy: number | null;
  venue: string | null;
  doi: string | null;
  /** OpenAlex ids (`W123`) of the works this one cites, for the graph's citation edges. */
  references: string[];
}

const Loose = z.object({
  id: z.string().optional(),
  doi: z.string().nullish(),
  title: z.string().nullish(),
  display_name: z.string().nullish(),
  publication_year: z.number().nullish(),
  publication_date: z.string().nullish(),
  cited_by_count: z.number().nullish(),
  authorships: z.array(z.object({ author: z.object({ display_name: z.string().nullish() }).nullish() })).nullish(),
  primary_location: z.object({ landing_page_url: z.string().nullish(), pdf_url: z.string().nullish(), source: z.object({ display_name: z.string().nullish() }).nullish() }).nullish(),
  best_oa_location: z.object({ pdf_url: z.string().nullish() }).nullish(),
  open_access: z.object({ is_oa: z.boolean().nullish(), oa_url: z.string().nullish() }).nullish(),
  abstract_inverted_index: z.record(z.string(), z.array(z.number())).nullish(),
  referenced_works: z.array(z.unknown()).nullish(),
});

const WORK_ID = /^(?:https:\/\/openalex\.org\/)?(W\d{1,12})$/;
const idOf = (s: unknown): string | null => (typeof s === "string" ? (WORK_ID.exec(s)?.[1] ?? null) : null);
/** Only web links are kept from provider data; anything else (javascript:, data:) is dropped. */
const web = (u: string | null | undefined): string | null => (u && /^https?:\/\/[^\s]+$/i.test(u) && u.length <= 2000 ? u : null);

/** OpenAlex ships abstracts as a word -> positions index; put the words back in order. */
export function abstractFromIndex(index: Record<string, number[]> | null | undefined): string {
  if (!index) return "";
  const slots: string[] = [];
  let count = 0;
  for (const [word, positions] of Object.entries(index)) {
    for (const p of positions) {
      if (p >= 0 && p < 20_000 && count++ < 20_000) slots[p] = word;
    }
  }
  return slots.filter((w) => w !== undefined).join(" ").slice(0, 6000);
}

export function toWork(raw: unknown): OpenAlexWork | null {
  const p = Loose.safeParse(raw);
  if (!p.success) return null;
  const w = p.data;
  const id = idOf(w.id);
  const title = (w.title ?? w.display_name ?? "").replace(/\s+/g, " ").trim();
  if (!id || !title) return null;
  const doi = w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//i, "") : null;
  const pdf = web(w.best_oa_location?.pdf_url) ?? web(w.primary_location?.pdf_url) ?? (w.open_access?.oa_url?.toLowerCase().endsWith(".pdf") ? web(w.open_access.oa_url) : null);
  return {
    id,
    title: title.slice(0, 500),
    authors: (w.authorships ?? []).map((a) => a.author?.display_name?.trim() ?? "").filter(Boolean).slice(0, 30),
    year: w.publication_year ?? null,
    publishedAt: w.publication_date && !Number.isNaN(Date.parse(w.publication_date)) ? new Date(w.publication_date).toISOString() : null,
    abstract: abstractFromIndex(w.abstract_inverted_index),
    url: web(w.primary_location?.landing_page_url) ?? (doi ? `https://doi.org/${doi}` : `https://openalex.org/${id}`),
    pdfUrl: pdf,
    openAccess: w.open_access?.is_oa === true,
    citedBy: w.cited_by_count ?? null,
    venue: w.primary_location?.source?.display_name?.trim() || null,
    doi,
    references: (w.referenced_works ?? []).map(idOf).filter((x): x is string => x !== null).slice(0, 500),
  };
}

const SELECT = "id,doi,title,display_name,publication_year,publication_date,authorships,primary_location,best_oa_location,open_access,abstract_inverted_index,cited_by_count,referenced_works";

function endpoint(path: string, params: Record<string, string>, mailto: string): string {
  const q = new URLSearchParams({ ...params, ...(mailto ? { mailto } : {}) });
  return `https://api.openalex.org/${path}?${q}`;
}

export async function searchOpenAlex(query: string, limit: number, safeFetch: SafeFetch, mailto = ""): Promise<OpenAlexWork[]> {
  const res = await safeFetch(endpoint("works", { search: query, "per-page": String(limit), select: SELECT }, mailto), { maxBytes: 3_000_000, expect: "json", timeoutMs: 10_000 });
  const body = JSON.parse(res.body.toString("utf8")) as { results?: unknown[] };
  return (body.results ?? []).map(toWork).filter((w): w is OpenAlexWork => w !== null);
}

export async function getOpenAlexWork(id: string, safeFetch: SafeFetch, mailto = ""): Promise<OpenAlexWork | null> {
  if (!/^W\d{1,12}$/.test(id)) return null;
  const res = await safeFetch(endpoint(`works/${id}`, { select: SELECT }, mailto), { maxBytes: 2_000_000, expect: "json", timeoutMs: 10_000 }).catch((e: unknown) => {
    // An id OpenAlex does not know is "no such work", not an outage.
    if (e instanceof SafeFetchError && e.code === "http_status" && e.status === 404) return null;
    throw e;
  });
  return res ? toWork(JSON.parse(res.body.toString("utf8"))) : null;
}

export const toResult = (w: OpenAlexWork): Omit<DiscoveryResult, "savedDocumentId"> => ({
  provider: "openalex", externalId: w.id, title: w.title, authors: w.authors, year: w.year, abstract: w.abstract,
  url: w.url, pdfUrl: w.pdfUrl, openAccess: w.openAccess, citedBy: w.citedBy, venue: w.venue,
});
