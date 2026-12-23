import { useEffect, useMemo, useRef, useState } from "react";
import type { Annotation, AnnotationColor } from "@curate-ai/shared";
import type { Notes } from "../lib/useAnnotations.js";
import { notesToMarkdown, sortNotes } from "../lib/anchors.js";
import { undoable } from "../lib/toast.js";
import { useHidden } from "../lib/useHidden.js";

const COLORS: AnnotationColor[] = ["yellow", "green", "blue", "pink"];

function Card({ a, replies, notes, onDelete, selected, focus, lost, onJump }: {
  onDelete: (id: string, what: string) => void; a: Annotation; replies: Annotation[]; notes: Notes; selected: boolean; focus: boolean; lost: boolean; onJump: (a: Annotation) => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected) card.current?.scrollIntoView?.({ block: "nearest" }); }, [selected]);
  useEffect(() => {
    if (focus) { card.current?.scrollIntoView?.({ block: "nearest" }); input.current?.focus(); }
  }, [focus]);

  const quote = a.anchor?.quote;
  const page = a.anchor?.type === "pdf" ? a.anchor.page : null;
  const submit = async (): Promise<void> => {
    const body = text.trim();
    if (!body) return;
    setText("");
    // The first comment is the highlight's own body; later ones are replies.
    if (a.kind === "highlight" && !a.bodyMd) await notes.edit(a.id, { bodyMd: body });
    else await notes.add({ kind: "note", bodyMd: body, parentId: a.id });
  };

  return (
    <div ref={card} className={`note${selected ? " sel" : ""}`} data-id={a.id}>
      {quote ? (
        <button type="button" className="jump" onClick={() => onJump(a)}>
          <span className={`swatch ${a.color ?? "yellow"}`} aria-hidden="true" />“{quote.length > 160 ? quote.slice(0, 160) + "…" : quote}”
          {page != null && <small> · p. {page}</small>}
        </button>
      ) : page != null ? (
        <button type="button" className="jump" onClick={() => onJump(a)}><small>Page {page}</small></button>
      ) : null}
      {lost && <small className="muted" style={{ display: "block" }}>Couldn't find this passage in the text any more. Your note is kept.</small>}
      {a.bodyMd && <p>{a.bodyMd}</p>}
      {replies.map((r) => (
        <p key={r.id} className="reply">{r.bodyMd} <button type="button" className="link" aria-label="Delete comment" onClick={() => onDelete(r.id, "Comment")}>×</button></p>
      ))}
      <div className="row" style={{ gap: 6 }}>
        <input ref={input} value={text} onChange={(e) => setText(e.target.value)} aria-label="Add a comment" placeholder="Add a comment…"
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }} enterKeyHint="send" />
        <button type="button" className="link" onClick={() => onDelete(a.id, "Note")}>Delete</button>
      </div>
    </div>
  );
}

export function NotesPanel({ notes, title, pageNow, selectedId, focusId, onJump, unanchored }: {
  notes: Notes; title: string; pageNow: number | null; selectedId: string | null; focusId: string | null; onJump: (a: Annotation) => void; unanchored?: Set<string>;
}) {
  const [q, setQ] = useState("");
  const [color, setColor] = useState<AnnotationColor | "">("");
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [onPage, setOnPage] = useState(true);
  const [copied, setCopied] = useState(false);

  const hidden = useHidden();
  const items = useMemo(() => notes.items.filter((a) => !hidden.has(a.id) && !(a.parentId && hidden.has(a.parentId))), [notes.items, hidden]);
  const onDelete = (id: string, what: string): void => undoable(id, `${what} deleted`, () => notes.remove(id));

  const replies = useMemo(() => {
    const m = new Map<string, Annotation[]>();
    items.filter((a) => a.parentId).forEach((a) => m.set(a.parentId!, [...(m.get(a.parentId!) ?? []), a]));
    return m;
  }, [items]);

  const roots = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return sortNotes(items.filter((a) => !a.parentId)).filter((a) => {
      if (color && a.color !== color) return false;
      if (!needle) return true;
      const hay = [a.anchor?.quote ?? "", a.bodyMd, ...(replies.get(a.id) ?? []).map((r) => r.bodyMd)].join(" ").toLowerCase();
      return hay.includes(needle);
    });
  }, [items, q, color, replies]);

  const total = items.filter((a) => !a.parentId).length;

  const addNote = async (): Promise<void> => {
    const body = draft.trim();
    if (!body || adding) return;
    setAdding(true);
    const anchor = onPage && pageNow != null ? ({ type: "pdf" as const, page: pageNow, quote: "", prefix: "", suffix: "", rects: [] }) : undefined;
    if (await notes.add({ kind: "note", bodyMd: body, anchor })) setDraft("");
    setAdding(false);
  };

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(notesToMarkdown(title, items));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked: nothing to do */ }
  };

  return (
    <aside className="notespanel" aria-label="Notes">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>Notes <small>{total || ""}</small></h3>
        <button type="button" className="link" disabled={total === 0} onClick={() => void copy()}>{copied ? "Copied" : "Copy as Markdown"}</button>
      </div>
      {total > 0 && (
        <>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search your notes" aria-label="Search your notes" />
          <div className="row" role="group" aria-label="Colour" style={{ margin: "8px 0" }}>
            <button type="button" className="chip" aria-pressed={color === ""} onClick={() => setColor("")}>All</button>
            {COLORS.map((c) => (
              <button key={c} type="button" className={`dot ${c}`} aria-pressed={color === c} aria-label={`${c} only`} onClick={() => setColor(color === c ? "" : c)} />
            ))}
          </div>
        </>
      )}
      {notes.error && <small role="alert" style={{ color: "var(--red)" }}>{notes.error}</small>}
      {notes.loading ? <small role="status">Loading notes…</small> : total === 0 ? (
        <p className="muted"><small>Select text in the paper to highlight it, or write a note below.</small></p>
      ) : roots.length === 0 ? (
        <p className="muted"><small>No notes match.</small></p>
      ) : (
        roots.map((a) => <Card key={a.id} a={a} replies={replies.get(a.id) ?? []} notes={notes} onDelete={onDelete} selected={selectedId === a.id} focus={focusId === a.id} lost={unanchored?.has(a.id) ?? false} onJump={onJump} />)
      )}
      <div className="newnote">
        <textarea rows={2} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Write a note…" aria-label="New note" />
        <div className="row" style={{ marginTop: 6, justifyContent: "space-between" }}>
          {pageNow != null ? (
            <label className="muted" style={{ fontSize: 12 }}>
              <input type="checkbox" checked={onPage} onChange={(e) => setOnPage(e.target.checked)} style={{ width: "auto" }} /> On page {pageNow}
            </label>
          ) : <span />}
          <button type="button" disabled={!draft.trim() || adding} onClick={() => void addNote()}>Add note</button>
        </div>
      </div>
    </aside>
  );
}
