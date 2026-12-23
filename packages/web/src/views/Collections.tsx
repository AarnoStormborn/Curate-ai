import { useState, type FormEvent } from "react";
import { Link } from "../lib/router.js";
import { createCollection, fetchCollections } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

export function Collections() {
  const [state, reload] = useAsync((s) => fetchCollections(s), "collections");
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setErr("");
    if (busy) return;
    setBusy(true);
    try { await createCollection(name.trim()); setName(""); reload(); }
    catch (x) { const m = x instanceof Error ? x.message : ""; setErr(m === "conflict" ? "You already have a collection with that name." : m === "limit_reached" ? "You've reached the limit of 100 collections." : "Couldn't create it. Try again."); }
    setBusy(false);
  };
  return (
    <>
      <h2>Collections</h2>
      <p className="muted">Reading lists you put in order, like a course or a literature review.</p>
      <form className="row" onSubmit={(e) => void create(e)}>
        <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="New collection name" aria-label="Collection name" />
        <button type="submit" disabled={!name.trim() || busy}>Create</button>
      </form>
      {err && <small role="alert" style={{ color: "var(--red)" }}>{err}</small>}
      {state.kind === "loading" && <Loading />}
      {state.kind === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.kind === "done" && (state.data.length === 0
        ? <Empty>No collections yet.</Empty>
        : <ul className="sourcelist">
            {state.data.map((c) => (
              <li key={c.id} className="item">
                <h3><Link to={`/collections/${c.id}`}>{c.name}</Link></h3>
                <small>{c.count} {c.count === 1 ? "paper" : "papers"} · {c.finished} read</small>
                {c.count > 0 && <div className="bar" aria-hidden="true"><i style={{ width: `${Math.round((c.finished / c.count) * 100)}%` }} /></div>}
              </li>
            ))}
          </ul>)}
    </>
  );
}
