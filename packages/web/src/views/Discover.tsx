import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "../lib/router.js";
import type { DiscoverResponse } from "@curate-ai/shared";
import { discover, fetchJob, importDiscovered, type DiscoverProvider } from "../api.js";
import { Empty, Loading } from "../components/States.js";

type Result = DiscoverResponse["results"][number];
type Imp = { k: "working" } | { k: "done"; id?: string } | { k: "error" };
const PROVIDERS: [string, string][] = [["", "Both"], ["openalex", "OpenAlex"], ["arxiv", "arXiv"]];
const POLL_MS = 1500;
const GIVE_UP_MS = 60_000;

export function Discover() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const provider = (params.get("provider") ?? "") as DiscoverProvider | "";
  const [draft, setDraft] = useState(q);
  const [res, setRes] = useState<DiscoverResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [imp, setImp] = useState<Record<string, Imp>>({});
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  useEffect(() => {
    if (q.length < 2) { setRes(null); return; }
    const ctl = new AbortController();
    setBusy(true); setErr("");
    discover(q, provider, ctl.signal)
      .then(setRes)
      .catch((e: unknown) => { if (!ctl.signal.aborted) setErr(e instanceof Error && e.message === "rate_limited" ? "Too many searches. Wait a moment." : "Couldn't search right now. Try again."); })
      .finally(() => { if (!ctl.signal.aborted) setBusy(false); });
    return () => ctl.abort();
  }, [q, provider]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const p = new URLSearchParams(params);
    p.set("q", draft.trim());
    setParams(p);
  };
  const setProvider = (v: string): void => {
    const p = new URLSearchParams(params);
    if (v) p.set("provider", v); else p.delete("provider");
    setParams(p);
  };

  const doImport = async (r: Result): Promise<void> => {
    const key = `${r.provider}:${r.externalId}`;
    setImp((m) => ({ ...m, [key]: { k: "working" } }));
    try {
      const jobId = await importDiscovered(r.provider, r.externalId);
      const started = Date.now();
      for (;;) {
        await new Promise((x) => setTimeout(x, POLL_MS));
        if (!alive.current) return;
        const j = await fetchJob(jobId);
        if (j.status === "done") return void setImp((m) => ({ ...m, [key]: { k: "done", id: j.documentId } }));
        if (j.status === "failed" || Date.now() - started > GIVE_UP_MS) throw new Error("failed");
      }
    } catch { if (alive.current) setImp((m) => ({ ...m, [key]: { k: "error" } })); }
  };

  return (
    <>
      <h2>Discover</h2>
      <p className="muted">Search OpenAlex and arXiv for papers beyond what's in Curate AI. Only your search words are sent.</p>
      <form className="row" onSubmit={submit}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Topic, title or author" aria-label="Search papers" />
        <button type="submit" disabled={draft.trim().length < 2}>Search</button>
      </form>
      <div className="row" role="group" aria-label="Provider" style={{ marginTop: 12 }}>
        {PROVIDERS.map(([v, l]) => <button key={v} type="button" className="chip" aria-pressed={provider === v} onClick={() => setProvider(v)}>{l}</button>)}
      </div>
      {busy && <Loading />}
      {err && <p role="alert" style={{ color: "var(--red)" }}>{err}</p>}
      {res?.errors.map((e) => <p key={e.provider} role="status"><small>{e.provider === "arxiv" ? "arXiv" : "OpenAlex"} didn't answer, so these results are from the other source.</small></p>)}
      {res && !busy && res.results.length === 0 && <Empty>No papers found.</Empty>}
      <ul className="sourcelist">
        {res?.results.map((r) => {
          const key = `${r.provider}:${r.externalId}`;
          const s = imp[key];
          const savedId = r.savedDocumentId ?? (s?.k === "done" ? s.id : undefined);
          return (
            <li key={key} className="item">
              <h3><a href={r.url} target="_blank" rel="noreferrer">{r.title}</a></h3>
              <small>{[r.authors.slice(0, 3).join(", ") + (r.authors.length > 3 ? " et al." : ""), r.year, r.venue, r.citedBy != null ? `${r.citedBy} citations` : "", r.openAccess ? "Open access" : ""].filter(Boolean).join(" · ")}</small>
              {r.abstract && <p className="muted" style={{ fontSize: 14 }}>{r.abstract.length > 280 ? `${r.abstract.slice(0, 280)}…` : r.abstract}</p>}
              <div className="row" style={{ gap: 12 }}>
                {savedId ? <Link to={`/read/${savedId}`}>In your library · Open</Link>
                  : <button type="button" disabled={s?.k === "working"} onClick={() => void doImport(r)}>{s?.k === "working" ? "Importing…" : "Save to library"}</button>}
                {s?.k === "error" && <small role="alert" style={{ color: "var(--red)" }}>Couldn't import that. Try again.</small>}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
