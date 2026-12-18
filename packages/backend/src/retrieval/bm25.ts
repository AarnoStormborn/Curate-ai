import type Database from "better-sqlite3";

export interface Bm25Hit {
  rowid: number;
  documentId: string;
  title: string;
  content: string;
  tags: string[];
  /** BM25 score (higher = better; negated from FTS5's negative ranking). */
  score: number;
}

/** Words that carry no topic. Natural questions are full of them, and they match every document. */
const STOPWORDS = new Set(
  (
    "a an the and or not but if of to in on at by for with from into onto over under as is are was were be been being " +
    "do does did doing have has had having it its this that these those there here what which who whom whose when where " +
    "why how can could should would will shall may might must about than then so such very just also i me my we our you your " +
    "he she they them their his her any some no nor too only own same both each few more most other"
  ).split(" "),
);
const MAX_QUERY_TERMS = 12;

/**
 * Convert a user query into a safe FTS5 MATCH expression.
 *
 * Every token is a quoted phrase, so user input can never inject FTS5 syntax. Terms are OR-ed and
 * stopwords dropped: AND-ing every word made a natural question ("how do I split documents into
 * chunks for RAG?") match nothing, because no document contains all of them. BM25 ranks documents
 * that match more, and rarer, terms first, so OR keeps precision at the top while recovering recall.
 * Returns null for an empty query.
 */
export function toFtsQuery(q: string): string | null {
  const all = q
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (all.length === 0) return null;
  const meaningful = all.filter((t) => !STOPWORDS.has(t));
  // A query made only of stopwords ("to be or not to be") is still a query.
  const tokens = [...new Set(meaningful.length > 0 ? meaningful : all)].slice(0, MAX_QUERY_TERMS);
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
}

/** BM25 keyword search over the FTS5 index (documents level). */
export function bm25Search(
  db: Database.Database,
  q: string,
  limit: number,
  viewerId: string | null = null,
): Bm25Hit[] {
  const query = toFtsQuery(q);
  if (!query) return [];
  const rows = db
    .prepare(
      `SELECT documents_fts.rowid, d.id AS document_id, d.title, d.content, d.tags,
              -bm25(documents_fts) AS score
       FROM documents_fts
       JOIN documents d ON d.rowid = documents_fts.rowid
       WHERE documents_fts MATCH ?
         AND (d.owner_id IS NULL OR d.owner_id = ?)
       ORDER BY score DESC
       LIMIT ?`,
    )
    .all(query, viewerId, limit) as Array<{
    rowid: number;
    document_id: string;
    title: string;
    content: string;
    tags: string;
    score: number;
  }>;
  return rows.map((r) => ({
    rowid: r.rowid,
    documentId: r.document_id,
    title: r.title,
    content: r.content,
    tags: JSON.parse(r.tags) as string[],
    score: r.score,
  }));
}
