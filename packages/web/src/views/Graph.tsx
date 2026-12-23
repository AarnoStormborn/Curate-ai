import { useMemo, useState } from "react";
import type { GraphEdge, GraphEdgeType, GraphResponse, ReadingStatus } from "@curate-ai/shared";
import { createLink, fetchGraph } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { findPath, focusLayout, forceLayout, neighbours, timelineLayout } from "../lib/graph.js";
import { GraphCanvas } from "../components/GraphCanvas.js";
import { GraphFilters, type Layout } from "../components/GraphFilters.js";
import { GraphPanel } from "../components/GraphPanel.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

function Body({ data }: { data: GraphResponse }) {
  const nodes = useMemo(() => data.nodes.filter((n) => n.type === "document"), [data]);
  const [extra, setExtra] = useState<GraphEdge[]>([]);
  const [layout, setLayout] = useState<Layout>("map");
  const [find, setFind] = useState("");
  const [status, setStatus] = useState<Set<ReadingStatus>>(new Set(["finished", "reading", "unread"]));
  const [types, setTypes] = useState<Set<GraphEdgeType>>(new Set(["cites", "similar", "link"]));
  const [sel, setSel] = useState<string | null>(null);
  const [path, setPath] = useState<string[]>([]);

  const allEdges = useMemo(() => [...data.edges, ...extra], [data, extra]);
  // The map is laid out once on the full graph, so toggling filters never rearranges it.
  const mapPos = useMemo(() => forceLayout(nodes, allEdges.filter((e) => e.type !== "tag" && e.type !== "author")), [nodes, allEdges]);

  const shown = useMemo(() => nodes.filter((n) => status.has(n.status ?? "unread")), [nodes, status]);
  const shownIds = useMemo(() => new Set(shown.map((n) => n.id)), [shown]);
  const edges = useMemo(() => allEdges.filter((e) => types.has(e.type) && shownIds.has(e.source) && shownIds.has(e.target)), [allEdges, types, shownIds]);
  const selId = sel && shownIds.has(sel) ? sel : null;
  const near = useMemo(() => (selId ? neighbours(selId, edges) : []), [selId, edges]);

  const { pos, ticks, rings } = useMemo(() => {
    if (layout === "time") return { ...timelineLayout(shown), rings: undefined };
    const centre = selId ?? shown[0]?.id;
    if (layout === "focus" && centre) return { ...focusLayout(centre, edges), ticks: undefined };
    return { pos: mapPos, ticks: undefined, rings: undefined };
  }, [layout, shown, selId, edges, mapPos]);

  const q = find.trim().toLowerCase();
  const lit = useMemo(() => {
    if (q) return new Set(shown.filter((n) => [n.label, n.short ?? "", ...n.tags].join(" ").toLowerCase().includes(q)).map((n) => n.id));
    if (path.length) return new Set(path);
    return new Set(selId ? [selId, ...near] : shown.map((n) => n.id));
  }, [q, shown, path, selId, near]);

  const pick = (id: string): void => { setSel(id); setPath([]); };
  const selected = nodes.find((n) => n.id === selId) ?? null;

  return (
    <>
      <small>{shown.length} {shown.length === 1 ? "paper" : "papers"}, {edges.length} {edges.length === 1 ? "connection" : "connections"}. Bigger circles have more highlights.</small>
      <GraphFilters layout={layout} onLayout={(l) => { setLayout(l); setPath([]); }} find={find} onFind={setFind}
        status={status} onStatus={(s) => { setStatus(s); setPath([]); }} types={types} onTypes={(t) => { setTypes(t); setPath([]); }} />
      <div className="gwrap">
        <GraphCanvas nodes={shown} edges={edges} pos={pos} selected={selId} path={path} lit={lit} ticks={ticks} rings={rings} onPick={pick} />
        <GraphPanel selected={selected} nodes={shown} shownEdges={edges} allEdges={allEdges} near={near} path={path} onPick={pick}
          onPath={(to) => { const p = selId ? findPath(selId, to, edges) : []; setPath(p); return p; }}
          onLink={async (to) => {
            if (!selId) return;
            const e = await createLink(selId, to);
            setExtra((x) => [...x, e]);
            setTypes((t) => new Set(t).add("link"));
          }} />
      </div>
    </>
  );
}

export function Graph() {
  const [state, reload] = useAsync(fetchGraph, "graph");
  return (
    <>
      <h2>Your reading graph</h2>
      {state.kind === "loading" && <Loading />}
      {state.kind === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.kind === "done" && (state.data.nodes.some((n) => n.type === "document")
        ? <Body data={state.data} />
        : <Empty>Your graph grows as you save and read papers.</Empty>)}
    </>
  );
}
