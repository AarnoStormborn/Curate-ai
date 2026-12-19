import type Database from "better-sqlite3";
import { cosine, documentVector, documentVectors, nearest, weightedMean } from "./vectors.js";

/**
 * Similarity thresholds for all-MiniLM-L6-v2 on paper abstracts, measured on 54 real OpenAlex papers
 * (9 each across retrieval, vision, genomics, climate, quantum, economics; 2026-12-20):
 *   same-field pairs   median 0.61, p5 0.37, p95 0.77
 *   cross-field pairs  median 0.02, p95 0.24, max 0.44
 * so a score of 0.45 or more was a same-field pair every time (precision 100%, 89% of same-field pairs kept),
 * 0.35 or more was right 98% of the time, and 0.6 is a close neighbour (about half of same-field pairs).
 * The set separates broad fields; neighbouring sub-fields will score closer together, so re-measure when
 * real libraries exist. (The 15-document seed set topped out near 0.68 and gave the earlier guesses.)
 */
export const RELATED_MIN = 0.45;
export const FAMILIAR_MIN = 0.6;
export const NEW_MAX = 0.35;
export const RECOMMEND_MIN = 0.35;
export const MIN_LIBRARY = 3;
const HALF_LIFE_DAYS = 60;
const DAY = 86_400_000;
const POOL_CAP = 5000;

export interface Because { documentId: string; title: string }

const titleOf = (db: Database.Database, id: string): string => (db.prepare("SELECT title FROM documents WHERE id = ?").get(id) as { title: string } | undefined)?.title ?? "";

/** Everything the viewer may see: public documents and their own. */
function visibleIds(db: Database.Database, userId: string | null): string[] {
  return (db
    .prepare("SELECT id FROM documents WHERE owner_id IS NULL OR owner_id = ? ORDER BY rowid DESC LIMIT ?")
    .all(userId, POOL_CAP) as Array<{ id: string }>).map((r) => r.id);
}

interface LibRow { document_id: string; status: "unread" | "reading" | "finished"; saved_at: string; last_read_at: string | null; link_only: number; highlights: number }

function libraryRows(db: Database.Database, userId: string): LibRow[] {
  return db
    .prepare(
      `SELECT li.document_id, li.status, li.saved_at, li.last_read_at,
         json_extract(d.metadata, '$.linkOnly') IS 1 AS link_only,
         (SELECT COUNT(*) FROM annotations a WHERE a.user_id = li.user_id AND a.document_id = li.document_id AND a.kind = 'highlight') AS highlights
       FROM library_items li JOIN documents d ON d.id = li.document_id WHERE li.user_id = ?`,
    )
    .all(userId) as LibRow[];
}

/** Papers close in meaning to this one, among public documents and the viewer's own. Never anyone else's. */
export function related(db: Database.Database, userId: string | null, documentId: string, k = 5): Array<{ documentId: string; title: string; source: string; year: number | null; because: Because[] }> {
  const target = documentVector(db, documentId);
  if (!target) return [];
  const pool = documentVectors(db, visibleIds(db, userId));
  return nearest(target, pool, k, RELATED_MIN, documentId).map(({ id }) => {
    const d = db.prepare("SELECT title, source, published_at FROM documents WHERE id = ?").get(id) as { title: string; source: string; published_at: string | null };
    const year = d.published_at ? Number(d.published_at.slice(0, 4)) : NaN;
    return { documentId: id, title: d.title, source: d.source, year: Number.isFinite(year) ? year : null, because: [] };
  });
}

/**
 * The next unread library item that best matches what the viewer has been reading. Finished or
 * highlighted papers weigh most, started ones less, saved-only least; weights halve every 60 days.
 * Returns null with a short library or when nothing is close enough, and always says why.
 */
export function readNext(db: Database.Database, userId: string, now = Date.now()): { documentId: string; title: string; because: Because[] } | null {
  const lib = libraryRows(db, userId);
  if (lib.length < MIN_LIBRARY) return null;
  const vecs = documentVectors(db, lib.map((l) => l.document_id));
  const weight = (l: LibRow): number => {
    const base = l.status === "finished" || l.highlights > 0 ? 1 : l.status === "reading" ? 0.6 : 0.3;
    const ageDays = (now - Date.parse(l.last_read_at ?? l.saved_at)) / DAY;
    return base * Math.pow(0.5, Math.max(0, ageDays) / HALF_LIFE_DAYS);
  };
  const interest = weightedMean(lib.flatMap((l) => (vecs.has(l.document_id) ? [{ vector: vecs.get(l.document_id)!, weight: weight(l) }] : [])));
  if (!interest) return null;

  let best: { l: LibRow; score: number; sim: number } | null = null;
  for (const l of lib) {
    const v = vecs.get(l.document_id);
    if (l.status !== "unread" || l.link_only || !v) continue;
    const sim = cosine(interest, v);
    if (sim < RECOMMEND_MIN) continue;
    // A small boost for what was saved recently.
    const score = sim + 0.05 * Math.pow(0.5, Math.max(0, (now - Date.parse(l.saved_at)) / DAY) / 30);
    if (!best || score > best.score) best = { l, score, sim };
  }
  if (!best) return null;
  const target = vecs.get(best.l.document_id)!;
  const sources = new Map([...vecs].filter(([id]) => lib.find((l) => l.document_id === id && l.status !== "unread")));
  const because = nearest(target, sources, 3, 0.3, best.l.document_id).map((n) => ({ documentId: n.id, title: titleOf(db, n.id) }));
  if (because.length === 0) return null; // no explanation, no recommendation
  return { documentId: best.l.document_id, title: titleOf(db, best.l.document_id), because };
}

/** Tags worth adding: those used by at least two of the viewer's most similar tagged documents. */
export function suggestTags(db: Database.Database, userId: string, documentId: string): Array<{ name: string; votes: number }> {
  const target = documentVector(db, documentId);
  if (!target) return [];
  const tagged = db
    .prepare("SELECT DISTINCT g.target_id AS id FROM taggings g JOIN tags t ON t.id = g.tag_id WHERE t.user_id = ? AND g.target_type = 'document' AND g.target_id != ?")
    .all(userId, documentId) as Array<{ id: string }>;
  const neighbours = nearest(target, documentVectors(db, tagged.map((t) => t.id)), 10, 0.4);
  const have = new Set((db.prepare("SELECT t.name FROM tags t JOIN taggings g ON g.tag_id = t.id WHERE t.user_id = ? AND g.target_id = ?").all(userId, documentId) as Array<{ name: string }>).map((r) => r.name.toLowerCase()));
  const votes = new Map<string, { name: string; votes: number }>();
  const get = db.prepare("SELECT t.name FROM tags t JOIN taggings g ON g.tag_id = t.id WHERE t.user_id = ? AND g.target_id = ?");
  for (const n of neighbours) {
    for (const { name } of get.all(userId, n.id) as Array<{ name: string }>) {
      if (have.has(name.toLowerCase())) continue;
      const cur = votes.get(name.toLowerCase());
      if (cur) cur.votes++;
      else votes.set(name.toLowerCase(), { name, votes: 1 });
    }
  }
  return [...votes.values()].filter((v) => v.votes >= 2).sort((a, b) => b.votes - a.votes || a.name.localeCompare(b.name)).slice(0, 8);
}

/** For search results: "familiar" when very close to something in the library, "new" when far from all of it. Similarity only. */
export function noveltyFor(db: Database.Database, userId: string, resultIds: string[]): Map<string, { kind: "familiar" | "new"; because: Because[] }> {
  const out = new Map<string, { kind: "familiar" | "new"; because: Because[] }>();
  const lib = libraryRows(db, userId);
  if (lib.length < MIN_LIBRARY) return out;
  const libVecs = documentVectors(db, lib.map((l) => l.document_id));
  if (libVecs.size < MIN_LIBRARY) return out;
  for (const id of resultIds) {
    const v = documentVector(db, id);
    if (!v) continue;
    const near = nearest(v, libVecs, 2, -1, id);
    const top = near[0];
    if (!top) continue;
    if (top.score >= FAMILIAR_MIN) out.set(id, { kind: "familiar", because: near.filter((n) => n.score >= FAMILIAR_MIN - 0.1).map((n) => ({ documentId: n.id, title: titleOf(db, n.id) })) });
    else if (top.score <= NEW_MAX) out.set(id, { kind: "new", because: [] });
  }
  return out;
}
