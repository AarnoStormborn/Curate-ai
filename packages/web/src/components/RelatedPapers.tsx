import { useState } from "react";
import { Link } from "../lib/router.js";
import { ApiError, fetchRelated, saveToLibrary } from "../api.js";
import { useOptional } from "../lib/useOptional.js";
import { Reason } from "./Reason.js";

function Row({ r }: { r: { documentId: string; title: string; source?: string; year?: number | null; because: { documentId: string; title: string }[] } }) {
  const [s, setS] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const save = async (): Promise<void> => {
    setS("saving");
    try { await saveToLibrary(r.documentId); setS("saved"); } catch (e) { setS(e instanceof ApiError ? "error" : "error"); }
  };
  return (
    <li className="relrow">
      <Link to={`/read/${r.documentId}`}>{r.title}</Link>
      <small className="muted"> {[r.source, r.year].filter(Boolean).join(" · ")}</small>
      <Reason because={r.because} />
      <div>
        {s === "saved" ? <small>Saved</small> : <button type="button" className="linkbtn" disabled={s === "saving"} onClick={() => void save()}>{s === "saving" ? "Saving…" : "Save"}</button>}
        {s === "error" && <small role="alert"> Couldn't save. Try again.</small>}
      </div>
    </li>
  );
}

/** Embedding neighbours of this paper. Not drawn at all when there is nothing close enough. */
export function RelatedPapers({ docId }: { docId: string }) {
  const items = useOptional((s) => fetchRelated(docId, s), (d) => (d.related.length ? d.related : null), docId);
  if (!items) return null;
  return (
    <details className="related" open>
      <summary><h3 style={{ display: "inline" }}>Related papers</h3></summary>
      <ul>{items.map((r) => <Row key={r.documentId} r={r} />)}</ul>
    </details>
  );
}
