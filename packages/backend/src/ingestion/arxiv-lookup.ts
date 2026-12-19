import { XMLParser } from "fast-xml-parser";
import type { SafeFetch } from "../net/safe-fetch.js";

export interface ArxivPaper {
  id: string;
  title: string;
  abstract: string;
  authors: string[];
  publishedAt: string | null;
  categories: string[];
}

const NEW_ID = "\\d{4}\\.\\d{4,5}";
const OLD_ID = "[a-z-]+(?:\\.[A-Z]{2})?\\/\\d{7}";
const ID = `(?:${NEW_ID}|${OLD_ID})`;
const URL_FORM = new RegExp(`^https?:\\/\\/(?:www\\.|export\\.)?arxiv\\.org\\/(?:abs|pdf|html)\\/(${ID})(?:v\\d+)?(?:\\.pdf)?\\/?$`, "i");
const SHORT_FORM = new RegExp(`^arxiv:\\s*(${ID})(?:v\\d+)?$`, "i");

/** The arXiv id (without version) in an arXiv link or `arXiv:` reference, or null. */
export function parseArxivId(input: string): string | null {
  const t = input.trim().split(/[?#]/)[0] ?? "";
  return (URL_FORM.exec(t) ?? SHORT_FORM.exec(input.trim()))?.[1] ?? null;
}

export const arxivAbsUrl = (id: string): string => `https://arxiv.org/abs/${id}`;
export const arxivPdfUrl = (id: string): string => `https://arxiv.org/pdf/${id}`;

const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string => (typeof v === "string" ? v : v && typeof v === "object" && typeof (v as { "#text"?: string })["#text"] === "string" ? (v as { "#text": string })["#text"] : "");
const clean = (s: string): string => s.replace(/\s+/g, " ").trim();

type Entry = Record<string, unknown>;

function entryToPaper(entry: Entry, id: string): ArxivPaper | null {
  const title = clean(text(entry.title));
  // arXiv answers an unknown id with a single entry whose title is "Error".
  if (!title || title.toLowerCase() === "error") return null;
  return {
    id,
    title,
    abstract: clean(text(entry.summary)),
    authors: arr(entry.author as Array<{ name?: unknown }> | { name?: unknown } | undefined).map((a) => clean(text(a.name))).filter(Boolean),
    publishedAt: text(entry.published) ? new Date(text(entry.published)).toISOString() : null,
    categories: arr(entry.category as Array<Record<string, string>> | Record<string, string> | undefined).map((c) => c["@_term"] ?? "").filter(Boolean),
  };
}

const parseFeed = (xml: Buffer): Entry[] =>
  arr((new XMLParser({ ignoreAttributes: false }).parse(xml.toString("utf8")) as { feed?: { entry?: Entry | Entry[] } }).feed?.entry);

/** Look one paper up on the arXiv API. Returns null when arXiv has no such paper. */
export async function lookupArxiv(id: string, safeFetch: SafeFetch): Promise<ArxivPaper | null> {
  const res = await safeFetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`, { maxBytes: 1_000_000, expect: "xml" });
  const entry = parseFeed(res.body)[0];
  return entry ? entryToPaper(entry, id) : null;
}

/** Search arXiv by words. The query is reduced to plain words, so it cannot carry arXiv query syntax. */
export async function searchArxiv(query: string, limit: number, safeFetch: SafeFetch): Promise<ArxivPaper[]> {
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 12);
  if (words.length === 0) return [];
  const search = words.map((w) => `all:${w}`).join(" AND ");
  const res = await safeFetch(`https://export.arxiv.org/api/query?search_query=${encodeURIComponent(search)}&start=0&max_results=${limit}&sortBy=relevance`, {
    maxBytes: 3_000_000, expect: "xml", timeoutMs: 10_000,
  });
  return parseFeed(res.body).flatMap((e) => {
    const id = parseArxivId(text(e.id));
    const paper = id ? entryToPaper(e, id) : null;
    return paper ? [paper] : [];
  });
}
