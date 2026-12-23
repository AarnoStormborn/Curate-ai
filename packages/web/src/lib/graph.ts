import type { GraphEdge, GraphEdgeType, GraphNode } from "@curate-ai/shared";

export type Pos = Record<string, [number, number]>;
export const W = 640;
export const H = 420;

export function neighbours(id: string, edges: GraphEdge[]): string[] {
  const out = new Set<string>();
  for (const e of edges) {
    if (e.source === id) out.add(e.target);
    else if (e.target === id) out.add(e.source);
  }
  return [...out];
}

/** Fewest-hop route between two papers (breadth first). Empty when they are not connected. */
export function findPath(from: string, to: string, edges: GraphEdge[]): string[] {
  const prev = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const n = queue.shift()!;
    for (const m of neighbours(n, edges)) if (!prev.has(m)) { prev.set(m, n); queue.push(m); }
  }
  if (!prev.has(to)) return [];
  const out: string[] = [];
  for (let n: string | null | undefined = to; n != null; n = prev.get(n)) out.unshift(n);
  return out;
}

export function onPath(path: string[], a: string, b: string): boolean {
  return path.some((n, k) => (n === a && path[k + 1] === b) || (n === b && path[k + 1] === a));
}

/** The unread paper most tied to papers already read, with how many. */
export function readNext(nodes: GraphNode[], edges: GraphEdge[]): { node: GraphNode; ties: number } | null {
  const status = new Map(nodes.map((n) => [n.id, n.status]));
  let best: { node: GraphNode; ties: number } | null = null;
  for (const n of nodes) {
    if (n.status !== "unread") continue;
    const ties = neighbours(n.id, edges).filter((m) => status.get(m) === "finished").length;
    if (ties > 0 && (!best || ties > best.ties)) best = { node: n, ties };
  }
  return best;
}

/** Deterministic force layout (Fruchterman-Reingold): the same graph always gives the same map. */
export function forceLayout(nodes: GraphNode[], edges: GraphEdge[], iterations = 220): Pos {
  const n = nodes.length;
  const pos: Pos = {};
  if (n === 0) return pos;
  nodes.forEach((node, i) => {
    const a = (2 * Math.PI * i) / n;
    pos[node.id] = [W / 2 + (W / 3) * Math.cos(a), H / 2 + (H / 3) * Math.sin(a)];
  });
  if (n === 1) { pos[nodes[0]!.id] = [W / 2, H / 2]; return pos; }
  const k = Math.sqrt((W * H) / n) * 0.7;
  const links = edges.filter((e) => pos[e.source] && pos[e.target]);
  for (let it = 0; it < iterations; it++) {
    const t = 1 - it / iterations;
    const d: Record<string, [number, number]> = {};
    nodes.forEach((x) => (d[x.id] = [0, 0]));
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = nodes[i]!.id, b = nodes[j]!.id;
      let dx = pos[a]![0] - pos[b]![0], dy = pos[a]![1] - pos[b]![1];
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const f = (k * k) / dist;
      dx /= dist; dy /= dist;
      d[a]![0] += dx * f; d[a]![1] += dy * f; d[b]![0] -= dx * f; d[b]![1] -= dy * f;
    }
    for (const e of links) {
      let dx = pos[e.source]![0] - pos[e.target]![0], dy = pos[e.source]![1] - pos[e.target]![1];
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const f = (dist * dist) / k * Math.min(2, 0.5 + e.weight * 0.5);
      dx /= dist; dy /= dist;
      d[e.source]![0] -= dx * f; d[e.source]![1] -= dy * f; d[e.target]![0] += dx * f; d[e.target]![1] += dy * f;
    }
    for (const x of nodes) {
      const [fx, fy] = d[x.id]!;
      const len = Math.max(0.01, Math.hypot(fx, fy));
      const step = Math.min(len, 30 * t + 1);
      const p = pos[x.id]!;
      p[0] = Math.min(W - 40, Math.max(40, p[0] + (fx / len) * step));
      p[1] = Math.min(H - 40, Math.max(40, p[1] + (fy / len) * step));
    }
  }
  return pos;
}

/** Years left to right, papers stacked in each column; undated papers go in the last column. */
export function timelineLayout(nodes: GraphNode[]): { pos: Pos; ticks: { x: number; label: string }[] } {
  const keys = [...new Set(nodes.map((n) => n.year ?? 0))].sort((a, b) => (a || 9999) - (b || 9999));
  const x = (k: number): number => (keys.length < 2 ? W / 2 : 50 + (keys.indexOf(k) * (W - 100)) / (keys.length - 1));
  const used = new Map<number, number>();
  const pos: Pos = {};
  for (const node of nodes) {
    const key = node.year ?? 0;
    const row = used.get(key) ?? 0;
    used.set(key, row + 1);
    pos[node.id] = [x(key), Math.max(40, H - 60 - row * 62 - (keys.indexOf(key) % 2) * 30)];
  }
  return { pos, ticks: keys.map((k) => ({ x: x(k), label: k ? String(k) : "Undated" })) };
}

/** The chosen paper in the middle, its connections around it, then theirs. */
export function focusLayout(sel: string, edges: GraphEdge[]): { pos: Pos; rings: number[] } {
  const near = neighbours(sel, edges);
  const second = [...new Set(near.flatMap((n) => neighbours(n, edges)))].filter((n) => n !== sel && !near.includes(n));
  const pos: Pos = { [sel]: [W / 2, H / 2] };
  const rings: number[] = [];
  [[near, 105], [second, 175]].forEach(([ring, r], k) => {
    const list = ring as string[], radius = r as number;
    if (list.length) rings.push(radius);
    list.forEach((id, j) => {
      const a = (2 * Math.PI * j) / list.length - Math.PI / 2 + k * 0.5;
      pos[id] = [W / 2 + radius * 1.4 * Math.cos(a), H / 2 + radius * Math.sin(a)];
    });
  });
  return { pos, rings };
}

export const EDGE_LABEL: Record<GraphEdgeType, string> = { cites: "Cites", similar: "Similar", author: "Author", tag: "My tags", link: "My links" };
export const STATUS_LABEL = { finished: "Read", reading: "Reading", unread: "To read" } as const;
