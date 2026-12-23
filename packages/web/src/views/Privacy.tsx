import type { ReactElement } from "react";
import { Link } from "../lib/router.js";
import { fetchPrivacy } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { ErrorState, Loading } from "../components/States.js";

/** The notice is markdown from the server. Headings, bullets and bold are enough for it, so no markdown library. */
function inline(t: string): (string | ReactElement)[] {
  return t.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith("**") ? <b key={i}>{p.slice(2, -2)}</b> : p));
}

export function Privacy() {
  const [state, reload] = useAsync((s) => fetchPrivacy(s));
  if (state.kind === "loading") return <Loading />;
  if (state.kind === "error") return <ErrorState message={state.message} onRetry={reload} />;
  const lines = state.data.text.split("\n");
  const out: ReactElement[] = [];
  let list: string[] = [];
  const flush = (): void => {
    if (list.length) out.push(<ul key={`u${out.length}`}>{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>);
    list = [];
  };
  lines.forEach((l, i) => {
    if (l.startsWith("- ")) return void list.push(l.slice(2));
    flush();
    if (l.startsWith("# ")) out.push(<h2 key={i}>{l.slice(2)}</h2>);
    else if (l.startsWith("## ")) out.push(<h3 key={i}>{l.slice(3)}</h3>);
    else if (l.trim()) out.push(<p key={i}>{inline(l)}</p>);
  });
  flush();
  return (
    <div style={{ maxWidth: 640, margin: "0 auto", padding: "24px 16px" }}>
      <p><Link to="/">← Curate AI</Link></p>
      {out}
      <small className="muted">Version {state.data.version}</small>
    </div>
  );
}
