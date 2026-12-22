import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "../lib/router.js";
import type { CollectionDetail } from "@curate-ai/shared";
import { deleteCollection, fetchCollection, removeFromCollection, reorderCollection } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

export function CollectionView() {
  const { id = "" } = useParams();
  return <Body key={id} id={id} />;
}

function Body({ id }: { id: string }) {
  const nav = useNavigate();
  const [state, reload] = useAsync((s) => fetchCollection(id, s));
  const [items, setItems] = useState<CollectionDetail["items"]>([]);
  const [err, setErr] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (state.kind === "done") setItems(state.data.items); }, [state]);

  const move = async (i: number, d: -1 | 1): Promise<void> => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    setItems(next);
    setErr(false);
    try { setItems(await reorderCollection(id, next.map((n) => n.documentId))); } catch { setErr(true); reload(); }
  };
  const remove = async (docId: string): Promise<void> => {
    setErr(false);
    try { await removeFromCollection(id, docId); setItems((l) => l.filter((x) => x.documentId !== docId)); } catch { setErr(true); }
  };
  const del = async (): Promise<void> => {
    try { await deleteCollection(id); nav("/collections", { replace: true }); } catch { setErr(true); setConfirm(false); }
  };

  if (state.kind === "loading") return <Loading />;
  if (state.kind === "error") return <ErrorState message={state.message} onRetry={reload} />;
  const c = state.data;
  return (
    <>
      <p><Link to="/collections">← Collections</Link></p>
      <h2>{c.name}</h2>
      {c.description && <p className="muted">{c.description}</p>}
      <p><small>{items.length} papers · <Link to={`/library?collection=${c.id}`}>See in library</Link></small></p>
      {items.length === 0 ? <Empty>Empty. Add papers from your library.</Empty> : (
        <ol className="sourcelist">
          {items.map((it, i) => (
            <li key={it.documentId} className="item">
              <h3><Link to={`/read/${it.documentId}`}>{it.title}</Link></h3>
              <small>{it.status ? `${it.status === "unread" ? "To read" : it.status === "reading" ? "Reading" : "Read"}${it.percent ? ` · ${it.percent}%` : ""}` : "Not in your library"}</small>
              <div className="row" style={{ gap: 10, marginTop: 6 }}>
                <button type="button" className="linkbtn" disabled={i === 0} aria-label={`Move ${it.title} up`} onClick={() => void move(i, -1)}>Up</button>
                <button type="button" className="linkbtn" disabled={i === items.length - 1} aria-label={`Move ${it.title} down`} onClick={() => void move(i, 1)}>Down</button>
                <button type="button" className="linkbtn" onClick={() => void remove(it.documentId)}>Remove from collection</button>
              </div>
            </li>
          ))}
        </ol>
      )}
      <div style={{ marginTop: 24 }}>
        {confirm ? (
          <span className="row"><small>Delete this collection? The papers stay in your library.</small>
            <button type="button" onClick={() => void del()}>Yes, delete</button>
            <button type="button" onClick={() => setConfirm(false)}>No</button></span>
        ) : <button type="button" className="linkbtn" onClick={() => setConfirm(true)}>Delete collection</button>}
      </div>
      {err && <p role="alert" style={{ color: "var(--red)" }}>Couldn't update. Try again.</p>}
    </>
  );
}
