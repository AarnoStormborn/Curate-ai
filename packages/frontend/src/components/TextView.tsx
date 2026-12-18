import { useEffect, useRef } from "react";
import type { ReadingPosition } from "@curate-ai/shared";

/** Web articles: readable text in the serif face; scroll fraction is the progress. */
export function TextView({ text, initial, onScroll }: { text: string; initial: ReadingPosition | null; onScroll: (fraction: number) => void }) {
  const furthest = useRef(0);
  useEffect(() => {
    if (initial && "scroll" in initial) {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      window.scrollTo({ top: initial.scroll * max });
    }
    const on = (): void => {
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const f = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 1;
      furthest.current = Math.max(furthest.current, f);
      onScroll(f);
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <article className="prose">
      {text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
    </article>
  );
}
