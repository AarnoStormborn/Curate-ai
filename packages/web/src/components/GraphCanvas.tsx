import type { GraphEdge, GraphNode } from "@curate-ai/shared";
import { H, onPath, W, type Pos } from "../lib/graph.js";

interface Props {
  nodes: GraphNode[];
  edges: GraphEdge[];
  pos: Pos;
  selected: string | null;
  path: string[];
  /** Nodes drawn at full strength; the rest fade. */
  lit: Set<string>;
  ticks?: { x: number; label: string }[];
  rings?: number[];
  onPick: (id: string) => void;
}

const cls = (s?: string): string => (s === "finished" ? "read" : s === "reading" ? "reading" : "unread");

export function GraphCanvas({ nodes, edges, pos, selected, path, lit, ticks, rings, onPick }: Props) {
  return (
    <div className="canvas">
      <svg id="graph" viewBox={`-36 0 ${W + 72} ${H}`} role="group" aria-label="Graph of papers">
        {rings?.map((r) => <circle key={r} cx={W / 2} cy={H / 2} r={r} className="ring" />)}
        {ticks?.map((t) => <text key={t.label} x={t.x} y={H - 12} className="axis">{t.label}</text>)}
        {edges.filter((e) => pos[e.source] && pos[e.target]).map((e) => {
          const a = pos[e.source]!, b = pos[e.target]!;
          const state = path.length ? (onPath(path, e.source, e.target) ? "path" : "far") : selected && (e.source === selected || e.target === selected) ? "near" : selected ? "far" : "";
          return <line key={`${e.source}-${e.target}-${e.type}`} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} className={`${e.type} ${state}`} />;
        })}
        {nodes.filter((n) => pos[n.id]).map((n) => {
          const p = pos[n.id]!;
          return (
            <g key={n.id} tabIndex={0} role="button" aria-label={n.label} aria-pressed={n.id === selected}
              className={`${cls(n.status)}${n.id === selected ? " sel" : ""}${lit.has(n.id) ? "" : " dim"}`}
              style={{ transform: `translate(${p[0]}px, ${p[1]}px)` }}
              onClick={() => onPick(n.id)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(n.id); } }}>
              <circle className="hit" r={44} />
              <circle r={9 + Math.min(n.highlights, 6)} />
              <text y={26 + Math.min(n.highlights, 6)}>{n.short ?? (n.label.length > 14 ? n.label.slice(0, 13) + "…" : n.label)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
