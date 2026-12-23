import type { GraphEdgeType, ReadingStatus } from "@curate-ai/shared";
import { EDGE_LABEL } from "../lib/graph.js";

export type Layout = "map" | "time" | "focus";
const LAYOUTS: [Layout, string][] = [["map", "Map"], ["time", "Timeline"], ["focus", "Focus"]];
const STATUSES: [ReadingStatus, string][] = [["finished", "● Read"], ["reading", "◐ Reading"], ["unread", "○ To read"]];
const TYPES: GraphEdgeType[] = ["cites", "similar", "author", "tag", "link"];

const flip = <T,>(set: Set<T>, v: T): Set<T> => { const s = new Set(set); if (s.has(v)) s.delete(v); else s.add(v); return s; };

export function GraphFilters(p: {
  layout: Layout; onLayout: (l: Layout) => void;
  find: string; onFind: (v: string) => void;
  status: Set<ReadingStatus>; onStatus: (s: Set<ReadingStatus>) => void;
  types: Set<GraphEdgeType>; onTypes: (s: Set<GraphEdgeType>) => void;
}) {
  return (
    <>
      <div className="gbar">
        <span role="group" aria-label="Layout" className="row" style={{ gap: 6 }}>
          {LAYOUTS.map(([v, l]) => <button key={v} type="button" className="chip" aria-pressed={p.layout === v} onClick={() => p.onLayout(v)}>{l}</button>)}
        </span>
        <input id="find" value={p.find} onChange={(e) => p.onFind(e.target.value)} placeholder="Find a paper or tag" aria-label="Find a paper or tag" />
      </div>
      <div className="gbar" role="group" aria-label="Status">
        <small>Show</small>
        {STATUSES.map(([v, l]) => <button key={v} type="button" className="chip" aria-pressed={p.status.has(v)} onClick={() => p.onStatus(flip(p.status, v))}>{l}</button>)}
      </div>
      <div className="gbar" role="group" aria-label="Connections">
        <small>Connect by</small>
        {TYPES.map((v) => <button key={v} type="button" className="chip" aria-pressed={p.types.has(v)} onClick={() => p.onTypes(flip(p.types, v))}>{EDGE_LABEL[v]}</button>)}
      </div>
    </>
  );
}
