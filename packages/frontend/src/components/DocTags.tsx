import { useEffect, useState, type FormEvent } from "react";
import type { TagItem } from "@curate-ai/shared";
import { addTag, fetchDocTags, removeDocTag } from "../api.js";
import { SuggestedTags } from "./SuggestedTags.js";

/** Your private tags on one paper: add, remove, and suggestions from similar tagged papers. */
export function DocTags({ docId }: { docId: string }) {
  const [tags, setTags] = useState<TagItem[] | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState(false);
  const load = (): void => { void fetchDocTags(docId).then(setTags).catch(() => setTags([])); };
  useEffect(load, [docId]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setErr(false);
    try { await addTag(docId, n); setName(""); load(); } catch { setErr(true); }
  };
  const remove = async (t: TagItem): Promise<void> => {
    setErr(false);
    try { await removeDocTag(docId, t.id); setTags((l) => (l ?? []).filter((x) => x.id !== t.id)); } catch { setErr(true); }
  };

  if (!tags) return null;
  return (
    <section aria-label="Tags" style={{ marginTop: 20 }}>
      <h3 style={{ fontSize: 14 }}>Tags</h3>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        {tags.map((t) => (
          <span key={t.id} className="chip" aria-pressed="false">
            {t.name}{" "}
            <button type="button" className="linkbtn" aria-label={`Remove tag ${t.name}`} onClick={() => void remove(t)}>×</button>
          </span>
        ))}
      </div>
      <form className="row" onSubmit={(e) => void add(e)} style={{ marginTop: 8 }}>
        <input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Add a tag" aria-label="Add a tag" />
        <button type="submit" disabled={!name.trim()}>Add</button>
      </form>
      {err && <small role="alert" style={{ color: "var(--red)" }}>Couldn't update tags. Try again.</small>}
      <SuggestedTags docId={docId} onAdded={load} />
    </section>
  );
}
