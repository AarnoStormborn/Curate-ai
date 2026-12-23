import { useEffect, useRef, useState } from "react";
import { useNavigate } from "../lib/router.js";
import { useTheme } from "../lib/theme.js";

const PAGES: [string, string][] = [["Desk", "/home"], ["Library", "/library"], ["Graph", "/graph"], ["Find new papers", "/discover"], ["Collections", "/collections"], ["Account", "/account"]];
export const OPEN_MENU = "curate:command-menu";

const typing = (t: EventTarget | null): boolean => t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

/** ⌘K or / from anywhere: go to a page, search the papers, or switch theme. */
export function CommandMenu() {
  const nav = useNavigate();
  const { toggle } = useTheme();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const back = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = (): void => {
      if (!(document.activeElement as HTMLElement | null)?.closest(".cmdk")) back.current = document.activeElement as HTMLElement | null;
      setQ(""); setAt(0); setOpen(true); };
    const key = (e: KeyboardEvent): void => {
      if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing(e.target))) { e.preventDefault(); show(); }
    };
    document.addEventListener("keydown", key);
    window.addEventListener(OPEN_MENU, show);
    return () => { document.removeEventListener("keydown", key); window.removeEventListener(OPEN_MENU, show); };
  }, []);

  if (!open) return null;
  const close = (): void => { setOpen(false); back.current?.focus(); };
  const term = q.trim();
  const items: [string, () => void][] = [
    ...(term ? [[`Search papers for “${term}”`, () => nav(`/search?q=${encodeURIComponent(term)}`)] as [string, () => void]] : []),
    ...PAGES.filter(([l]) => l.toLowerCase().includes(term.toLowerCase())).map(([l, to]) => [l, () => nav(to)] as [string, () => void]),
    ...("switch theme".includes(term.toLowerCase()) ? [["Switch theme", toggle] as [string, () => void]] : []),
  ];
  const run = (i: number): void => { const item = items[i]; if (item) { close(); item[1](); } };

  return (
    <div className="cmdk-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="cmdk" role="dialog" aria-modal="true" aria-label="Command menu">
        <input autoFocus value={q} placeholder="Go to, or search papers…" role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={`cmdk-${at}`} aria-label="Command"
          onChange={(e) => { setQ(e.target.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            else if (e.key === "Enter") run(at);
            else if (e.key === "ArrowDown" || e.key === "ArrowUp") setAt((at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % Math.max(items.length, 1));
            else if (e.key !== "Tab") return;
            e.preventDefault();
          }} />
        <ul id="cmdk-list" role="listbox">
          {items.map(([label], i) => (
            <li key={label} id={`cmdk-${i}`} role="option" aria-selected={i === at} onMouseEnter={() => setAt(i)} onClick={() => run(i)}>{label}</li>
          ))}
        </ul>
        <small><kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>↵</kbd> open · <kbd>esc</kbd> close</small>
      </div>
    </div>
  );
}
