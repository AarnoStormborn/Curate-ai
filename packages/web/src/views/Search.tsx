import { useEffect, useState } from "react";
import { useSearchParams } from "../lib/router.js";
import { Link } from "../lib/router.js";
import type { NoteSearchResponse, SearchResponse } from "@curate-ai/shared";
import { search, searchNotes } from "../api.js";
import { SearchBar } from "../components/SearchBar.js";
import { SourceChips } from "../components/SourceChips.js";
import { ResultItem } from "../components/ResultItem.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "done"; data: SearchResponse }
  | { kind: "notes"; data: NoteSearchResponse };

export default function Search() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const source = params.get("source") ?? "";
  const notesScope = params.get("scope") === "notes";
  const [state, setState] = useState<State>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!q) {
      setState({ kind: "idle" });
      return;
    }
    const ctl = new AbortController();
    setState({ kind: "loading" });
    (notesScope
      ? searchNotes(q, ctl.signal).then((data) => setState({ kind: "notes", data }))
      : search(q, { sourceType: source || undefined, signal: ctl.signal }).then((data) => setState({ kind: "done", data })))
      .catch((e: unknown) => {
        if (ctl.signal.aborted) return;
        setState({ kind: "error", message: e instanceof Error ? e.message : "Search failed." });
      });
    return () => ctl.abort();
  }, [q, source, notesScope, attempt]);

  const update = (next: { q?: string; source?: string; scope?: string }): void => {
    const p = new URLSearchParams();
    const nq = next.q ?? q;
    const ns = next.source ?? source;
    if (nq) p.set("q", nq);
    const nsc = next.scope ?? (notesScope ? "notes" : "");
    if (ns && nsc !== "notes") p.set("source", ns);
    if (nsc === "notes") p.set("scope", "notes");
    setParams(p);
  };

  return (
    <>
      <SearchBar key={q} initial={q} onSubmit={(v) => update({ q: v })} />
      <div className="scope" role="group" aria-label="Search in">
        <button type="button" className="chip" aria-pressed={!notesScope} onClick={() => update({ scope: "" })}>Papers</button>
        <button type="button" className="chip" aria-pressed={notesScope} onClick={() => update({ scope: "notes" })}>My notes</button>
      </div>
      {!notesScope && <SourceChips value={source} onChange={(v) => update({ source: v })} />}
      <div style={{ marginTop: 16 }}>
        {state.kind === "idle" && <Empty>Search by topic, title or idea. Results match meaning, not just words.</Empty>}
        {state.kind === "loading" && <Loading label="Searching…" />}
        {state.kind === "error" && <ErrorState message={state.message} onRetry={() => setAttempt((n) => n + 1)} />}
        {state.kind === "notes" && (
          <>
            <small role="status">{state.data.results.length} {state.data.results.length === 1 ? "note" : "notes"}</small>
            {state.data.results.length === 0 ? <Empty>No notes match. Try other words.</Empty> : state.data.results.map((n) => (
              <article key={n.annotationId} className="item">
                <p style={{ margin: 0 }}>{n.text}</p>
                {n.quote && <small className="reason">“{n.quote}”</small>}
                <small>
                  <Link to={`/read/${n.documentId}`}>{n.title}</Link>{n.page ? ` · p. ${n.page}` : ""}
                </small>
              </article>
            ))}
          </>
        )}
        {state.kind === "done" && (
          <>
            <small role="status">
              {state.data.results.length} {state.data.results.length === 1 ? "result" : "results"}
            </small>
            {state.data.results.length === 0 ? (
              <Empty>Nothing found. Try fewer or different words.</Empty>
            ) : (
              state.data.results.map((r) => <ResultItem key={r.documentId} result={r} />)
            )}
          </>
        )}
      </div>
    </>
  );
}
