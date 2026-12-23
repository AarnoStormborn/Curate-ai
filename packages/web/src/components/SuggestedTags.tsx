import { useEffect, useState } from "react";
import { addTag, fetchTagSuggestions } from "../api.js";
import { useOptional } from "../lib/useOptional.js";

/** Tags voted by the most similar tagged papers in the library. Click to accept, × to ignore. */
export function SuggestedTags({ docId, onAdded }: { docId: string; onAdded?: () => void }) {
  const found = useOptional((s) => fetchTagSuggestions(docId, s), (d) => (d.suggestions.length ? d.suggestions : null), docId);
  const [left, setLeft] = useState<{ name: string; votes: number }[]>([]);
  const [added, setAdded] = useState<string[]>([]);
  const [err, setErr] = useState(false);
  useEffect(() => { setLeft(found ?? []); setAdded([]); }, [found]);

  if (!found) return null;
  const drop = (name: string): void => setLeft((l) => l.filter((t) => t.name !== name));
  const accept = async (name: string): Promise<void> => {
    setErr(false);
    try { await addTag(docId, name); setAdded((a) => [...a, name]); drop(name); onAdded?.(); } catch { setErr(true); }
  };
  if (left.length === 0 && added.length === 0) return null;
  return (
    <div className="suggest">
      <small>Suggested tags, from similar papers in your library</small>
      <div className="row" style={{ gap: 6, marginTop: 4 }}>
        {added.map((n) => <span key={n} className="tag new">{n} ✓</span>)}
        {left.map((t) => (
          <span key={t.name} className="tag chiplike" title={`${t.votes} similar papers have this tag`}>
            <button type="button" className="linkbtn" onClick={() => void accept(t.name)} aria-label={`Add tag ${t.name}`}>{t.name}</button>
            <button type="button" className="linkbtn" onClick={() => drop(t.name)} aria-label={`Ignore ${t.name}`}>×</button>
          </span>
        ))}
      </div>
      {err && <small role="alert">Couldn't add that tag. Try again.</small>}
    </div>
  );
}
