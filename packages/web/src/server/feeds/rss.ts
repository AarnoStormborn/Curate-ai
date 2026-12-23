import { XMLParser } from "fast-xml-parser";
import type { RawItem } from "./types.js";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string): string =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
const plain = (html: string): string => decode(decode(html).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

type Node = Record<string, unknown>;
const arr = (v: unknown): Node[] => (v == null ? [] : ((Array.isArray(v) ? v : [v]) as Node[]));
const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : ((v as Node | undefined)?.["#text"] as string) ?? "");

/** RSS 2.0, RSS 1.0 (RDF) and Atom. */
export function parseFeed(xml: string, feedUrl: string, sourceName: string, category: string): RawItem[] {
  // Entities are decoded here, not by the parser, which gives up on large feeds.
  const doc = new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false }).parse(xml) as Node;
  const rss = doc.rss as Node | undefined;
  const channel = rss?.channel as Node | undefined;
  const entries = arr(channel?.item ?? (doc["rdf:RDF"] as Node | undefined)?.item ?? (doc.feed as Node | undefined)?.entry);
  return entries.flatMap((e): RawItem[] => {
    const links = arr(e.link);
    const alternate = links.find((l) => typeof l === "object" && (l["@_rel"] ?? "alternate") === "alternate");
    const url = decode((alternate?.["@_href"] as string | undefined) ?? text(links[0])).trim();
    const title = plain(text(e.title));
    if (!title || !/^https?:\/\//.test(url)) return [];
    const content = plain(text(e["content:encoded"] ?? e.content ?? e.description ?? e.summary));
    const date = Date.parse(text(e.pubDate ?? e.published ?? e.updated ?? e["dc:date"]));
    return [
      {
        title,
        url,
        source: sourceName,
        sourceType: "rss",
        summary: content.slice(0, 500),
        content: content.slice(0, 4000) || title,
        publishedAt: Number.isNaN(date) ? undefined : new Date(date).toISOString(),
        tags: arr(e.category).map((c) => plain(text(c) || String(c["@_term"] ?? ""))).filter(Boolean),
        metadata: { feed: feedUrl, category },
      },
    ];
  });
}
