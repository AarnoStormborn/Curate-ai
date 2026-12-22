import { useRef, useState } from "react";
import { Link } from "../lib/router.js";
import { ApiError, uploadPdf } from "../api.js";

const MAX_BYTES = 50 * 1024 * 1024;

const MESSAGES: Record<string, string> = {
  quota_exceeded: "You've used all your file storage. Remove a PDF to make room.",
  document_limit_reached: "You've reached your document limit.",
  no_file: "Choose a PDF first.",
};

type S = { k: "idle" } | { k: "working" } | { k: "done"; id: string } | { k: "error"; message: string; id?: string };

export function UploadPdf({ onAdded }: { onAdded?: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [s, setS] = useState<S>({ k: "idle" });

  const pick = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    if (file.size > MAX_BYTES) return setS({ k: "error", message: "That file is over 50 MB." });
    if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return setS({ k: "error", message: "Only PDF files can be uploaded." });
    setS({ k: "working" });
    try {
      const r = await uploadPdf(file);
      setS({ k: "done", id: r.documentId });
      onAdded?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setS({ k: "error", message: "You've already uploaded this file.", id: String(e.body?.documentId ?? "") || undefined });
      } else {
        setS({ k: "error", message: e instanceof ApiError ? (MESSAGES[e.message] ?? "Couldn't upload that file. Try again.") : "Couldn't upload that file. Try again." });
      }
    } finally {
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div style={{ marginTop: 8 }}>
      <input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="Upload a PDF" onChange={(e) => void pick(e.target.files?.[0])} />
      <button type="button" className="linkbtn" disabled={s.k === "working"} onClick={() => input.current?.click()}>
        {s.k === "working" ? "Uploading…" : "Upload a PDF"}
      </button>
      <small className="muted" style={{ display: "block" }}>Private to you. Only upload files you have the right to store.</small>
      <small aria-live="polite">
        {s.k === "done" && <>Uploaded. <Link to={`/read/${s.id}`}>Open it</Link></>}
        {s.k === "error" && (
          <span style={{ color: "var(--red)" }}>{s.message} {s.id && <Link to={`/read/${s.id}`}>Open it</Link>}</span>
        )}
      </small>
    </div>
  );
}
