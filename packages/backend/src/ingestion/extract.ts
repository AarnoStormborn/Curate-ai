import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";

export interface ExtractedPage {
  title: string;
  /** Plain text only. Fetched HTML is never stored or rendered. */
  text: string;
  excerpt: string | null;
  publishedAt: string | null;
}

const MAX_TEXT = 200_000;
const MAX_TITLE = 300;

const tidy = (s: string): string => s.replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

type Doc = ReturnType<typeof parseHTML>["document"];

function meta(document: Doc, selectors: string[]): string | null {
  for (const sel of selectors) {
    const v = document.querySelector(sel)?.getAttribute("content")?.trim();
    if (v) return v;
  }
  return null;
}

function isoDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Pull the readable article out of a page. Returns empty text for pages with nothing to read. */
export function extractPage(html: string): ExtractedPage {
  const { document } = parseHTML(html);
  const ogTitle = meta(document, ['meta[property="og:title"]', 'meta[name="citation_title"]', 'meta[name="twitter:title"]']);
  const docTitle = document.querySelector("title")?.textContent ?? "";
  const published = meta(document, [
    'meta[property="article:published_time"]', 'meta[name="citation_publication_date"]', 'meta[name="citation_date"]', 'meta[name="date"]',
  ]);

  let article: { title?: string | null; textContent?: string | null; excerpt?: string | null; publishedTime?: string | null } | null = null;
  try {
    article = new Readability(document as never, { charThreshold: 100 }).parse();
  } catch {
    article = null;
  }
  const title = oneLine(ogTitle || article?.title || docTitle).slice(0, MAX_TITLE);
  const text = tidy(article?.textContent ?? "").slice(0, MAX_TEXT);
  const excerpt = article?.excerpt ? oneLine(article.excerpt).slice(0, 400) : null;
  return { title, text, excerpt, publishedAt: isoDate(article?.publishedTime) ?? isoDate(published) };
}
