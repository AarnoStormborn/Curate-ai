import { useState } from "react";
import type { SearchResult } from "@curate-ai/shared";
import { ApiError, saveToLibrary } from "../api.js";

const fmtDate = (iso: string | null | undefined): string => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { year: "numeric", month: "short" }) : "";
};

type SaveState = "idle" | "saving" | "saved" | "error";

export function ResultItem({ result }: { result: SearchResult }) {
  const [save, setSave] = useState<SaveState>("idle");
  const [note, setNote] = useState("");

  const onSave = async (): Promise<void> => {
    setSave("saving");
    try {
      await saveToLibrary(result.documentId);
      setSave("saved");
    } catch (e) {
      setSave("error");
      setNote(e instanceof ApiError && e.status === 404 ? "Saving isn't available yet." : "Couldn't save. Try again.");
    }
  };

  const date = fmtDate(result.publishedAt);
  return (
    <article className="item">
      <h3>
        {result.url ? <a href={result.url} target="_blank" rel="noreferrer">{result.title}</a> : result.title}
      </h3>
      <small>{[result.source, date].filter(Boolean).join(" · ")}</small>
      {result.snippet && <p>{result.snippet}</p>}
      <div className="meta">
        {result.tags.slice(0, 4).map((t) => <span key={t} className="tag">{t}</span>)}
        <span className="spacer" />
        {save === "error" && <small role="alert">{note}</small>}
        {save === "saved" ? (
          <small>Saved</small>
        ) : (
          <button type="button" className="linkbtn" disabled={save === "saving"} onClick={() => void onSave()}>
            {save === "saving" ? "Saving…" : "Save"}
          </button>
        )}
      </div>
    </article>
  );
}
