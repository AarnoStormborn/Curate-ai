import type Database from "better-sqlite3";
import type { GraphEdge, GraphNode } from "@curate-ai/shared";
import { documentVectors, nearest } from "./vectors.js";

export const MAX_GRAPH_NODES = 300;
export const MAX_GRAPH_EDGES = 1500;
export const SIMILAR_MIN = 0.6;
const SIMILAR_PER_NODE = 5;
const GROUP_CAP = 30; // a tag or author shared by more documents than this adds no signal and many pairs

export type EdgeKind = "similar" | "tag" | "author" | "link" | "cites";
export const EDGE_KINDS: EdgeKind[] = ["cites", "similar", "tag", "author", "link"];

interface NodeRow {
  id: string; title: string; metadata: string; published_at: string | null;
  status: GraphNode["status"] | null; percent: number | null; highlights: number;
}

export interface GraphOptions {
  scope: "library" | "read";
  types: EdgeKind[];
  center?: string | undefined;
  depth: number;
}

/** Pairs within a group, each pair once. */
function pairs(ids: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const list = [...new Set(ids)].sort();
  if (list.length > GROUP_CAP) return out;
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) out.push([list[i]!, list[j]!]);
  return out;
}

const key = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * The viewer's reading graph. Nodes are documents in their library (or only those they have read).
 * Edges are computed per request from data the viewer owns or can see: embedding similarity, shared
 * tags, shared authors, and links they made. Nothing here reads another user's data.
 */
export function buildGraph(db: Database.Database, userId: string, o: GraphOptions): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const statusFilter = o.scope === "read" ? "AND li.status IN ('reading','finished')" : "";
  const rows = db
    .prepare(
      `SELECT d.id, d.title, d.metadata, d.published_at, li.status, li.percent,
         (SELECT COUNT(*) FROM annotations a WHERE a.user_id = li.user_id AND a.document_id = d.id AND a.kind = 'highlight') AS highlights
       FROM library_items li JOIN documents d ON d.id = li.document_id
       WHERE li.user_id = ? ${statusFilter}
       ORDER BY COALESCE(li.last_read_at, li.saved_at) DESC LIMIT ?`,
    )
    .all(userId, MAX_GRAPH_NODES) as NodeRow[];

  // A centre outside the library (a paper you are looking at) is still shown.
  if (o.center && !rows.some((r) => r.id === o.center)) {
    const c = db
      .prepare(
        `SELECT d.id, d.title, d.metadata, d.published_at, NULL AS status, NULL AS percent,
           (SELECT COUNT(*) FROM annotations a WHERE a.user_id = ? AND a.document_id = d.id AND a.kind = 'highlight') AS highlights
         FROM documents d WHERE d.id = ? AND (d.owner_id IS NULL OR d.owner_id = ?)`,
      )
      .get(userId, o.center, userId) as NodeRow | undefined;
    if (c) rows.push(c);
  }
  const ids = rows.map((r) => r.id);
  const inScope = new Set(ids);

  const tagsByDoc = new Map<string, string[]>();
  const docsByTag = new Map<string, string[]>();
  for (const r of db
    .prepare("SELECT g.target_id AS doc, t.id AS tag_id, t.name FROM taggings g JOIN tags t ON t.id = g.tag_id WHERE t.user_id = ? AND g.target_type = 'document'")
    .all(userId) as Array<{ doc: string; tag_id: string; name: string }>) {
    if (!inScope.has(r.doc)) continue;
    (tagsByDoc.get(r.doc) ?? tagsByDoc.set(r.doc, []).get(r.doc)!).push(r.name);
    (docsByTag.get(r.tag_id) ?? docsByTag.set(r.tag_id, []).get(r.tag_id)!).push(r.doc);
  }

  const weights = new Map<string, { source: string; target: string; type: EdgeKind; weight: number }>();
  const add = (a: string, b: string, type: EdgeKind, weight: number): void => {
    const k = `${type}\u0001${key(a, b)}`;
    const cur = weights.get(k);
    if (cur) cur.weight += weight;
    else weights.set(k, { source: a < b ? a : b, target: a < b ? b : a, type, weight });
  };

  if (o.types.includes("cites")) {
    // Imported papers carry the OpenAlex ids they cite. An edge points from the citing paper to the cited one,
    // and only appears when both are in the graph.
    const byOpenAlex = new Map<string, string>();
    for (const r of rows) {
      const oa = (JSON.parse(r.metadata) as { openalexId?: unknown }).openalexId;
      if (typeof oa === "string") byOpenAlex.set(oa, r.id);
    }
    for (const r of rows) {
      const refs = (JSON.parse(r.metadata) as { references?: unknown }).references;
      if (!Array.isArray(refs)) continue;
      for (const ref of refs) {
        const target = typeof ref === "string" ? byOpenAlex.get(ref) : undefined;
        if (target && target !== r.id) weights.set(`cites\u0001${r.id}\u0001${target}`, { source: r.id, target, type: "cites", weight: 1 });
      }
    }
  }
  if (o.types.includes("similar")) {
    const vecs = documentVectors(db, ids);
    for (const [id, v] of vecs) {
      for (const n of nearest(v, vecs, SIMILAR_PER_NODE, SIMILAR_MIN, id)) {
        const k = `similar\u0001${key(id, n.id)}`;
        if (!weights.has(k)) add(id, n.id, "similar", Math.round(n.score * 1000) / 1000);
      }
    }
  }
  if (o.types.includes("tag")) for (const group of docsByTag.values()) for (const [a, b] of pairs(group)) add(a, b, "tag", 1);
  if (o.types.includes("author")) {
    const byAuthor = new Map<string, string[]>();
    for (const r of rows) {
      const authors = (JSON.parse(r.metadata) as { authors?: unknown }).authors;
      if (!Array.isArray(authors)) continue;
      for (const a of authors) if (typeof a === "string" && a.trim()) (byAuthor.get(a.trim().toLowerCase()) ?? byAuthor.set(a.trim().toLowerCase(), []).get(a.trim().toLowerCase())!).push(r.id);
    }
    for (const group of byAuthor.values()) for (const [a, b] of pairs(group)) add(a, b, "author", 1);
  }
  if (o.types.includes("link")) {
    for (const l of db.prepare("SELECT from_id, to_id FROM links WHERE user_id = ?").all(userId) as Array<{ from_id: string; to_id: string }>) {
      if (inScope.has(l.from_id) && inScope.has(l.to_id)) add(l.from_id, l.to_id, "link", 1);
    }
  }

  // Strongest first, so the cap drops the weakest.
  let edges = [...weights.values()].sort((a, b) => b.weight - a.weight).slice(0, MAX_GRAPH_EDGES);

  let keep = inScope;
  if (o.center && inScope.has(o.center)) {
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      (adj.get(e.source) ?? adj.set(e.source, []).get(e.source)!).push(e.target);
      (adj.get(e.target) ?? adj.set(e.target, []).get(e.target)!).push(e.source);
    }
    keep = new Set([o.center]);
    let frontier = [o.center];
    for (let d = 0; d < o.depth && frontier.length; d++) {
      const next: string[] = [];
      for (const id of frontier) for (const n of adj.get(id) ?? []) if (!keep.has(n)) { keep.add(n); next.push(n); }
      frontier = next;
    }
    edges = edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  }

  const nodes: GraphNode[] = rows
    .filter((r) => keep.has(r.id))
    .map((r) => {
      const year = r.published_at ? Number(r.published_at.slice(0, 4)) : NaN;
      return {
        id: r.id, type: "document" as const, label: r.title, year: Number.isFinite(year) ? year : null,
        ...(r.status ? { status: r.status } : {}), percent: r.percent, highlights: r.highlights, tags: tagsByDoc.get(r.id) ?? [],
      };
    });
  return { nodes, edges };
}
