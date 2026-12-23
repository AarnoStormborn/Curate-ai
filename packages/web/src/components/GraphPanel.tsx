import { useState } from "react";
import { Link } from "../lib/router.js";
import type { GraphEdge, GraphNode } from "@curate-ai/shared";
import { EDGE_LABEL, STATUS_LABEL, readNext } from "../lib/graph.js";

export function GraphPanel({ selected, nodes, shownEdges, allEdges, near, onPick, onPath, onLink, path }: {
  selected: GraphNode | null; nodes: GraphNode[]; shownEdges: GraphEdge[]; allEdges: GraphEdge[]; near: string[];
  onPick: (id: string) => void; onPath: (to: string) => string[]; onLink: (to: string) => Promise<void>; path: string[];
}) {
  const [other, setOther] = useState("");
  const [msg, setMsg] = useState("");
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const next = readNext(nodes, allEdges);
  const readNextLine = next && (
    <p className="muted">Read next: <button type="button" className="link" onClick={() => onPick(next.node.id)}>{next.node.label}</button> (tied to {next.ties} you have read)</p>
  );
  if (!selected) return (
    <aside aria-live="polite">
      <p className="muted">{nodes.length ? "Pick a paper to see its connections." : "Nothing to show. Turn a status back on."}</p>
      {readNextLine}
    </aside>
  );

  const types = (id: string): string =>
    shownEdges.filter((e) => (e.source === selected.id && e.target === id) || (e.target === selected.id && e.source === id)).map((e) => EDGE_LABEL[e.type].toLowerCase()).join(", ");
  return (
    <aside aria-live="polite">
      <h3>{selected.label}</h3>
      <small>
        {[selected.year, selected.status && STATUS_LABEL[selected.status], `${selected.highlights} highlights`, selected.tags.join(", ")].filter(Boolean).join(" · ")}
      </small>
      <div style={{ marginTop: 10 }}><Link className="btn primary" to={`/read/${selected.id}`}>Open</Link></div>
      <p>{near.length ? "Connected to" : "No connections with these filters."}</p>
      <ul>
        {near.map((id) => (
          <li key={id}>
            <button type="button" className="link" onClick={() => onPick(id)}>{byId.get(id)?.label ?? id}</button>
            <small> · {types(id)}</small>
          </li>
        ))}
      </ul>
      <select value={other} onChange={(e) => { setOther(e.target.value); setMsg(""); }} aria-label="Another paper">
        <option value="">Choose another paper…</option>
        {nodes.filter((n) => n.id !== selected.id).map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
      </select>
      <div className="row" style={{ marginTop: 8 }}>
        <button type="button" disabled={!other} onClick={() => setMsg(onPath(other).length ? "" : "No path with these filters.")}>Show path</button>
        <button type="button" disabled={!other} onClick={() => void onLink(other).then(() => setMsg("Linked.")).catch(() => setMsg("Couldn't link them. Try again."))}>Link them</button>
      </div>
      <small role="status" style={{ display: "block" }}>{msg}</small>
      {path.length > 0 && <p className="muted">{path.map((id) => byId.get(id)?.label ?? id).join(" → ")}</p>}
      {readNextLine}
    </aside>
  );
}
