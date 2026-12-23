import { useEffect, useState } from "react";
import { Link, useSearchParams } from "../lib/router.js";
import type { LibraryEntry, ReadingStatus } from "@curate-ai/shared";
import { addToCollection, fetchCollections, fetchLibraryEntries, fetchTags, removeFromLibrary, renameDocument, setStatus, type LibrarySort } from "../api.js";
import { clearCache, mutateCache, useAsync } from "../lib/useAsync.js";
import { useHidden } from "../lib/useHidden.js";
import { Empty, ErrorState, Loading } from "../components/States.js";
import { Shelf } from "../components/Shelf.js";
import { undoable } from "../lib/toast.js";

const STATUSES: [string, string][] = [["", "All"], ["unread", "To read"], ["reading", "Reading"], ["finished", "Read"]];
const LABEL: Record<ReadingStatus, string> = { unread: "To read", reading: "Reading", finished: "Read" };
const SORTS: [LibrarySort, string][] = [["recent", "Recently read"], ["saved", "Recently saved"], ["title", "Title"]];

const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

function Row({ e, onStatus, onRemove, collections }: { e: LibraryEntry; onStatus: (s: ReadingStatus) => Promise<void>; onRemove: () => void; collections: { id: string; name: string }[] }) {
  const [title, setTitle] = useState(e.title);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(e.title);
  const [added, setAdded] = useState("");
  const rename = (): void => {
    const t = draft.trim();
    if (!t || t === title) return setEditing(false);
    void renameDocument(e.documentId, t).then(() => { setTitle(t); setEditing(false); }).catch(() => setErr(true));
  };
  const [err, setErr] = useState(false);
  const act = (p: Promise<void>): void => void p.catch(() => setErr(true));
  const meta = [e.source, LABEL[e.status], e.percent != null && e.percent > 0 ? `${e.percent}%` : "", e.lastReadAt ? `last read ${day(e.lastReadAt)}` : `saved ${day(e.savedAt)}`].filter(Boolean).join(" · ");
  return (
    <li className="item">
      {editing ? (
        <form className="row" onSubmit={(ev) => { ev.preventDefault(); rename(); }}>
          <input value={draft} maxLength={300} aria-label="Title" onChange={(ev) => setDraft(ev.target.value)} />
          <button type="submit">Save</button>
          <button type="button" onClick={() => setEditing(false)}>Cancel</button>
        </form>
      ) : <h3><Link to={`/read/${e.documentId}`}>{title}</Link></h3>}
      <small>{meta}</small>
      {e.percent != null && <div className="bar" aria-hidden="true"><i style={{ width: `${e.percent}%` }} /></div>}
      <div className="row" style={{ gap: 12, marginTop: 8 }}>
        <label className="muted" style={{ fontSize: 13 }}>
          Status{" "}
          <select value={e.status} style={{ width: "auto", padding: "2px 6px" }} aria-label={`Status of ${title}`} onChange={(ev) => act(onStatus(ev.target.value as ReadingStatus))}>
            {(Object.keys(LABEL) as ReadingStatus[]).map((s) => <option key={s} value={s}>{LABEL[s]}</option>)}
          </select>
        </label>
        {!editing && <button type="button" className="linkbtn" onClick={() => { setDraft(title); setEditing(true); }}>Rename</button>}
        {collections.length > 0 && (
          <select value="" aria-label={`Add ${title} to a collection`} style={{ width: "auto", padding: "2px 6px" }}
            onChange={(ev) => { const c = collections.find((x) => x.id === ev.target.value); if (c) void addToCollection(c.id, e.documentId).then(() => setAdded(c.name)).catch(() => setErr(true)); }}>
            <option value="">{added ? `Added to ${added}` : "Add to collection…"}</option>
            {collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <button type="button" className="linkbtn" onClick={onRemove}>Remove</button>
        {err && <small role="alert">Couldn't update. Try again.</small>}
      </div>
    </li>
  );
}

export function Library() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const tag = params.get("tag") ?? "";
  const collection = params.get("collection") ?? "";
  const sort = (SORTS.find(([s]) => s === params.get("sort"))?.[0] ?? "recent") as LibrarySort;
  const set = (k: string, v: string): void => {
    const p = new URLSearchParams(params);
    if (v) p.set(k, v); else p.delete(k);
    setParams(p);
  };
  // Remounting on a new filter reloads the list (useAsync loads once per mount).
  return <LibraryBody key={`${status}|${sort}|${tag}|${collection}`} status={status} sort={sort} tag={tag} collection={collection} set={set} />;
}

function LibraryBody({ status, sort, tag, collection, set }: { status: string; sort: LibrarySort; tag: string; collection: string; set: (k: string, v: string) => void }) {
  const [state, reload] = useAsync((s) => fetchLibraryEntries({ status, sort, tag, collection }, s), `library:${status}|${sort}|${tag}|${collection}`);
  const [tags] = useAsync((s) => fetchTags(s), "tags");
  const [cols] = useAsync((s) => fetchCollections(s), "collections");
  const collections = cols.kind === "done" ? cols.data : [];
  const [items, setItems] = useState<LibraryEntry[]>([]);
  useEffect(() => { if (state.kind === "done") setItems(state.data); }, [state]);
  const hidden = useHidden();
  const shown = items.filter((e) => !hidden.has(e.documentId));

  return (
    <>
      <p><Link to="/home">← Desk</Link></p>
      <div className="blockhead"><h2>Your library</h2><Link className="btn small" to="/collections">Collections</Link></div>
      <div className="gbar">
        <span role="group" aria-label="Status" className="row" style={{ gap: 6 }}>
          {STATUSES.map(([v, l]) => <button key={v} type="button" className="chip" aria-pressed={status === v} onClick={() => set("status", v)}>{l}</button>)}
        </span>
        <label className="muted" style={{ fontSize: 13 }}>Sort{" "}
          <select value={sort} onChange={(e) => set("sort", e.target.value)} style={{ width: "auto", padding: "2px 6px" }} aria-label="Sort by">
            {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
      </div>
      {(tags.kind === "done" && tags.data.length > 0) && (
        <span role="group" aria-label="Tag" className="row" style={{ gap: 6, marginBottom: 12 }}>
          {tags.data.map((t) => <button key={t.id} type="button" className="chip" aria-pressed={tag === t.name} onClick={() => set("tag", tag === t.name ? "" : t.name)}>{t.name}</button>)}
        </span>
      )}
      {collection && <p><small>Showing one collection. <button type="button" className="linkbtn" onClick={() => set("collection", "")}>Show everything</button></small></p>}
      {state.kind === "loading" && <Loading />}
      {state.kind === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.kind === "done" && (shown.length === 0
        ? <Empty>{status ? "Nothing here yet." : <>Your library is empty. <Link to="/search">Find a paper</Link> to start.</>}</Empty>
        : <><Shelf items={shown} /><ul className="sourcelist">
            {shown.map((e) => (
              <Row key={e.documentId} e={e} collections={collections}
                onStatus={async (s) => {
                  const before = items;
                  setItems((l) => (status && s !== status ? l.filter((x) => x.documentId !== e.documentId) : l.map((x) => (x.documentId === e.documentId ? { ...x, status: s } : x))));
                  try { await setStatus(e.documentId, s); clearCache(); } catch (x) { setItems(before); throw x; }
                }}
                onRemove={() => undoable(e.documentId, "Removed from your library. Notes are kept.", async () => {
                  await removeFromLibrary(e.documentId);
                  mutateCache<LibraryEntry[]>("library:", (l) => l.filter((x) => x.documentId !== e.documentId));
                })} />
            ))}
          </ul></>)}
    </>
  );
}
