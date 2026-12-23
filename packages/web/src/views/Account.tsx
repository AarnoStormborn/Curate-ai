import { useState } from "react";
import { Link, useNavigate } from "../lib/router.js";
import { deleteAccount, exportMyData, fetchUsage } from "../api.js";
import { useAuth } from "../auth.js";
import { useAsync } from "../lib/useAsync.js";

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(n > 0 && n < 10 * 1024 * 1024 ? 1 : 0)} MB`;

export function Account() {
  const { me, refresh } = useAuth();
  const nav = useNavigate();
  const [usage] = useAsync(fetchUsage);
  const [msg, setMsg] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  const download = async (): Promise<void> => {
    setMsg("");
    try {
      const url = URL.createObjectURL(await exportMyData());
      const a = document.createElement("a");
      a.href = url;
      a.download = "curate-ai-export.json";
      a.click();
      URL.revokeObjectURL(url);
    } catch { setMsg("Couldn't prepare your export. Try again."); }
  };

  const remove = async (): Promise<void> => {
    setBusy(true);
    setMsg("");
    try {
      await deleteAccount();
      await refresh();
      nav("/", { replace: true });
    } catch { setMsg("Couldn't delete your account. Try again."); setBusy(false); }
  };

  return (
    <div className="account-page">
      <h2>Account</h2>
      <p>{me?.user?.name} {me?.user?.email !== me?.user?.name && <small>{me?.user?.email}</small>}</p>

      {usage.kind === "done" && (
        <section className="section" aria-label="Usage">
          <h3>Your space</h3>
          <small>{mb(usage.data.fileBytes)} of {mb(usage.data.fileQuotaBytes)} used for PDFs · {usage.data.documents} of {usage.data.documentLimit} documents</small>
          <div className="bar" aria-hidden="true"><i style={{ width: `${Math.min(100, (usage.data.fileBytes / usage.data.fileQuotaBytes) * 100)}%` }} /></div>
        </section>
      )}

      <section className="section">
        <h3>Your data</h3>
        <p className="muted">Notes, highlights, library and sources are private to you. Nobody else can see them, and they are never used for anyone else's suggestions. <Link to="/privacy">Read the privacy notice</Link>.</p>
        <button type="button" onClick={() => void download()}>Download my data</button>
      </section>

      <section className="section">
        <h3>Delete account</h3>
        <p className="muted">This removes your library, notes, sources and uploaded PDFs for good. It can't be undone.</p>
        {!confirming ? (
          <button type="button" onClick={() => setConfirming(true)}>Delete my account…</button>
        ) : (
          <div className="row">
            <label className="muted" style={{ fontSize: 13, flex: 1 }}>Type <b>delete</b> to confirm
              <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type delete to confirm" autoComplete="off" />
            </label>
            <button type="button" disabled={typed.trim().toLowerCase() !== "delete" || busy} onClick={() => void remove()}>{busy ? "Deleting…" : "Delete everything"}</button>
            <button type="button" onClick={() => { setConfirming(false); setTyped(""); }}>Cancel</button>
          </div>
        )}
      </section>
      {msg && <p role="alert" style={{ color: "var(--red)" }}>{msg}</p>}
    </div>
  );
}
