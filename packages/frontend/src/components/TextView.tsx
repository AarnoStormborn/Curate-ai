import { useEffect, useMemo, useRef } from "react";
import type { Annotation, ReadingPosition } from "@curate-ai/shared";
import { locateText, textSelection, type Pending } from "../lib/anchors.js";

interface Para { start: number; text: string }

function paragraphs(text: string): Para[] {
  const out: Para[] = [];
  let cursor = 0;
  for (const chunk of text.split(/\n{2,}/)) {
    const at = text.indexOf(chunk, cursor);
    out.push({ start: at, text: chunk });
    cursor = at + chunk.length;
  }
  return out;
}

/** Web articles: readable text in the serif face; scroll fraction is the progress. */
export function TextView({ text, initial, onScroll, annotations, onSelect, focus, onPickNote }: {
  onPickNote?: (id: string) => void;
  text: string; initial: ReadingPosition | null; onScroll: (fraction: number) => void;
  annotations: Annotation[]; onSelect: (p: Pending | null) => void; focus: { id: string; tick: number } | null;
}) {
  const root = useRef<HTMLElement>(null);
  const paras = useMemo(() => paragraphs(text), [text]);
  const marks = useMemo(
    () => annotations.flatMap((a) => {
      if (a.parentId || a.anchor?.type !== "text") return [];
      const r = locateText(text, a.anchor);
      return r ? [{ id: a.id, color: a.color ?? "yellow", s: r[0], e: r[1] }] : [];
    }).sort((x, y) => x.s - y.s),
    [annotations, text],
  );

  useEffect(() => {
    if (initial && "scroll" in initial) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo({ top: initial.scroll * max });
    }
    const on = (): void => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      onScroll(max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 1);
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!focus) return;
    const el = root.current?.querySelector<HTMLElement>(`mark[data-id="${CSS.escape(focus.id)}"]`);
    if (!el) return;
    el.scrollIntoView?.({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1200);
  }, [focus]);

  return (
    <article ref={root} className="prose" onMouseUp={() => root.current && onSelect(textSelection(getSelection(), root.current, text))}
      onKeyUp={() => root.current && onSelect(textSelection(getSelection(), root.current, text))} onMouseDown={() => onSelect(null)}>
      {paras.map((p) => {
        const end = p.start + p.text.length;
        const parts: React.ReactNode[] = [];
        let at = p.start;
        for (const m of marks) {
          if (m.e <= at || m.s >= end) continue;
          const s = Math.max(m.s, at), e = Math.min(m.e, end);
          if (s > at) parts.push(text.slice(at, s));
          parts.push(<mark key={`${m.id}-${s}`} className={`c-${m.color}`} data-id={m.id} onClick={() => { if (getSelection()?.isCollapsed) onPickNote?.(m.id); }}>{text.slice(s, e)}</mark>);
          at = e;
        }
        if (at < end) parts.push(text.slice(at, end));
        return <p key={p.start} data-start={p.start}>{parts}</p>;
      })}
    </article>
  );
}
