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

