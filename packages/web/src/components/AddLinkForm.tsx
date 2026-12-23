import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "../lib/router.js";
import { addUrl, fetchJob } from "../api.js";
import { UploadPdf } from "./UploadPdf.js";
import { SuggestedTags } from "./SuggestedTags.js";

type S = { k: "idle" } | { k: "working" } | { k: "done"; documentId?: string; linkOnly?: boolean } | { k: "error"; message: string };
const POLL_MS = 1500;
const GIVE_UP_MS = 60_000;

export function AddLinkForm({ onAdded }: { onAdded?: () => void }) {
  const [url, setUrl] = useState("");
  const [s, setS] = useState<S>({ k: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const poll = (jobId: string, started: number): void => {
    timer.current = setTimeout(() => {
      fetchJob(jobId)
        .then((j) => {
          if (j.status === "done") {
            setS({ k: "done", documentId: j.documentId, linkOnly: j.result?.status === "link_only" });
            onAdded?.();
          } else if (j.status === "failed") setS({ k: "error", message: j.error ?? "Couldn't read that page." });
          else if (Date.now() - started > GIVE_UP_MS) setS({ k: "error", message: "This is taking too long. Check back later." });
          else poll(jobId, started);
        })
        .catch((e: unknown) => setS({ k: "error", message: e instanceof Error ? e.message : "Couldn't check progress." }));
    }, POLL_MS);
  };

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const value = url.trim();
    if (!value) return;
    clearTimeout(timer.current);
    setS({ k: "working" });
    try {
      const r = await addUrl(value);
      setUrl("");
      poll(r.jobId, Date.now());
    } catch (err) {
      setS({ k: "error", message: err instanceof Error ? err.message : "Couldn't add that link." });
    }
  };

  return (
    <div className="addform">
      <form className="row" style={{ flexWrap: "nowrap" }} onSubmit={(e) => void submit(e)}>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a link or DOI" aria-label="Link or DOI" />
        <button type="submit" disabled={s.k === "working" || !url.trim()}>Add</button>
      </form>
      <small role="status">
        {s.k === "working" && "Adding…"}
        {s.k === "done" && (<>{s.linkOnly ? "Saved as a link. We couldn't read the page, but you can add your own notes." : "Added."} {s.documentId && <Link to={`/read/${s.documentId}`}>Open it</Link>}</>)}
        {s.k === "error" && <span style={{ color: "var(--red)" }}>{s.message}</span>}
      </small>
      <UploadPdf onAdded={onAdded} />
      {s.k === "done" && s.documentId && <SuggestedTags docId={s.documentId} />}
    </div>
  );
}
