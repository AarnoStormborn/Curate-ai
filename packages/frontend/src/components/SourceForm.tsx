import { useState, type FormEvent } from "react";
import type { Source, SourceInput } from "@curate-ai/shared";
import { isHttps, ACCESS_LABEL, TYPE_LABEL } from "../lib/sources.js";

const EMPTY: SourceInput = { name: "", homepageUrl: null, type: "journal", isPaid: true, accessVia: "personal", proxyPrefix: null, costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null, notes: "" };

export function SourceForm({ initial, onSave, onCancel }: { initial?: Source; onSave: (v: SourceInput) => Promise<void>; onCancel: () => void }) {
  const [v, setV] = useState<SourceInput>(initial ? { ...EMPTY, ...initial } : EMPTY);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof SourceInput>(k: K, val: SourceInput[K]): void => setV((x) => ({ ...x, [k]: val }));
  const text = (s: string): string | null => (s.trim() === "" ? null : s.trim());

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const name = v.name.trim();
    if (!name) return setErr("Give the source a name.");
    if (v.homepageUrl && !isHttps(v.homepageUrl)) return setErr("The website must be an https link.");
    if (v.accessVia === "institution" && v.proxyPrefix && !isHttps(v.proxyPrefix)) return setErr("The library proxy must be an https link.");
    if (v.costAmount != null && (!Number.isFinite(v.costAmount) || v.costAmount < 0)) return setErr("The cost must be a positive number.");
    if (v.costCurrency && !/^[A-Za-z]{3}$/.test(v.costCurrency)) return setErr("Use a three-letter currency code, like USD.");
    setErr(null);
    setBusy(true);
    try {
      await onSave({
        ...v, name, homepageUrl: text(v.homepageUrl ?? ""), proxyPrefix: v.accessVia === "institution" ? text(v.proxyPrefix ?? "") : null,
        costCurrency: v.costCurrency ? v.costCurrency.toUpperCase() : null,
        ...(v.isPaid ? {} : { costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null }),
      });
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Couldn't save. Try again.");
      setBusy(false);
    }
  };

  return (
    <form className="sourceform" onSubmit={(e) => void submit(e)} aria-label={initial ? "Edit source" : "Add source"}>
      <label>Name<input value={v.name} onChange={(e) => set("name", e.target.value)} required maxLength={120} /></label>
      <label>Website<input value={v.homepageUrl ?? ""} onChange={(e) => set("homepageUrl", e.target.value)} placeholder="https://" inputMode="url" /></label>
      <div className="row">
        <label>Type
          <select value={v.type} onChange={(e) => set("type", e.target.value as SourceInput["type"])}>
            {Object.entries(TYPE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label>How I get in
          <select value={v.accessVia} onChange={(e) => set("accessVia", e.target.value as SourceInput["accessVia"])}>
            {Object.entries(ACCESS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
      </div>
      {v.accessVia === "institution" && (
        <label>Library proxy address (optional)
          <input value={v.proxyPrefix ?? ""} onChange={(e) => set("proxyPrefix", e.target.value)} placeholder="https://login.proxy.example.edu/login?url=" inputMode="url" />
          <small className="muted">Used only in your browser to build the link. Nothing is fetched through it.</small>
        </label>
      )}
      <label className="check"><input type="checkbox" checked={v.isPaid} onChange={(e) => set("isPaid", e.target.checked)} /> This is a paid source</label>
      {v.isPaid && (
        <div className="row">
          <label>Cost<input type="number" min="0" step="0.01" value={v.costAmount ?? ""} onChange={(e) => set("costAmount", e.target.value === "" ? null : Number(e.target.value))} /></label>
          <label>Currency<input value={v.costCurrency ?? ""} onChange={(e) => set("costCurrency", e.target.value)} maxLength={3} placeholder="USD" /></label>
          <label>Billed
            <select value={v.billingPeriod ?? ""} onChange={(e) => set("billingPeriod", (e.target.value || null) as SourceInput["billingPeriod"])}>
              <option value="">—</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option>
            </select>
          </label>
          <label>Renews on<input type="date" value={v.renewsOn ?? ""} onChange={(e) => set("renewsOn", e.target.value || null)} /></label>
        </div>
      )}
      <label>Notes
        <textarea rows={2} value={v.notes} onChange={(e) => set("notes", e.target.value)} maxLength={2000} />
        <small className="muted">Never put passwords, cookies or access tokens here. Sign in on the provider's own site.</small>
      </label>
      {err && <small role="alert" style={{ color: "var(--red)" }}>{err}</small>}
      <div className="row">
        <button type="submit" className="primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
