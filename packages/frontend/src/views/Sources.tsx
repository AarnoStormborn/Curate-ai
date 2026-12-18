import { useEffect, useState } from "react";
import type { Source, SourceInput } from "@curate-ai/shared";
import { createSource, deleteSource, fetchSources, updateSource } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { ACCESS_LABEL, TYPE_LABEL, costText, renewalText, sortSources, sourceLink } from "../lib/sources.js";
import { SourceForm } from "../components/SourceForm.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

function Row({ s, onEdit, onDelete }: { s: Source; onEdit: () => void; onDelete: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState(false);
  const link = sourceLink(s);
  const renewal = s.isPaid ? renewalText(s.renewsOn) : null;
  const cost = s.isPaid ? costText(s) : "";
  return (
    <li className="item sourcerow">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h3>{link ? <a href={link} target="_blank" rel="noopener noreferrer">{s.name} ↗</a> : s.name}</h3>
        <span className="tag">{TYPE_LABEL[s.type]}</span>
      </div>
      <small>{[s.isPaid ? "Paid" : "Free", cost, ACCESS_LABEL[s.accessVia]].filter(Boolean).join(" · ")}</small>
      {renewal && <small className={renewal.soon ? "renewsoon" : "muted"} style={{ display: "block" }}>{renewal.text}</small>}
      {s.notes && <p className="muted">{s.notes}</p>}
      <div className="row" style={{ gap: 12 }}>
        {confirm ? (
          <>
            <small>Remove “{s.name}” from your sources?</small>
            <button type="button" className="linkbtn" onClick={() => void onDelete().catch(() => { setErr(true); setConfirm(false); })}>Yes, remove</button>
            <button type="button" className="linkbtn" onClick={() => setConfirm(false)}>No</button>
          </>
        ) : (
          <>
            <button type="button" className="linkbtn" onClick={onEdit}>Edit</button>
            <button type="button" className="linkbtn" onClick={() => setConfirm(true)}>Remove</button>
          </>
        )}
        {err && <small role="alert">Couldn't remove it. Try again.</small>}
      </div>
    </li>
  );
}

export function Sources() {
  const [state, reload] = useAsync(fetchSources);
  const [list, setList] = useState<Source[]>([]);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  useEffect(() => { if (state.kind === "done") setList(state.data); }, [state]);

  const save = async (input: SourceInput): Promise<void> => {
    if (editing && editing !== "new") {
      const s = await updateSource(editing, input);
      setList((l) => l.map((x) => (x.id === s.id ? s : x)));
    } else {
      const s = await createSource(input);
      setList((l) => [...l, s]);
    }
    setEditing(null);
  };
  const remove = async (id: string): Promise<void> => {
    await deleteSource(id);
    setList((l) => l.filter((x) => x.id !== id));
  };

  return (
    <>
      <div className="desk-head">
        <div>
          <h2>Your sources</h2>
          <small>Keep track of what you pay for and when it renews. Curate AI never asks for or stores your logins.</small>
        </div>
        {editing === null && <button type="button" onClick={() => setEditing("new")}>Add a source</button>}
      </div>
      {editing === "new" && <SourceForm onSave={save} onCancel={() => setEditing(null)} />}
      {state.kind === "loading" && <Loading />}
      {state.kind === "error" && <ErrorState message={state.message} onRetry={reload} />}
      {state.kind === "done" && list.length === 0 && editing !== "new" && <Empty>No sources yet. Add a journal, database or newsletter you use.</Empty>}
      {state.kind === "done" && (
        <ul className="sourcelist">
          {sortSources(list).map((s) =>
            editing === s.id
              ? <li key={s.id} className="item"><SourceForm initial={s} onSave={save} onCancel={() => setEditing(null)} /></li>
              : <Row key={s.id} s={s} onEdit={() => setEditing(s.id)} onDelete={() => remove(s.id)} />)}
        </ul>
      )}
    </>
  );
}
