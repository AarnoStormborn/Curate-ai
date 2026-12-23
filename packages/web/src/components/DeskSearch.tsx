import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "../lib/router.js";
import { SearchIcon } from "./Icons.js";
import { OPEN_MENU } from "./CommandMenu.js";

/** The bar on top of the desk. Typing filters your own items; the links below go wider. */
export function DeskSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const q = value.trim();
  const to = (path: string): string => (q ? `${path}?q=${encodeURIComponent(q)}` : path);
  const nav = useNavigate();
  return (
    <div className="desksearch">
      <form role="search" onSubmit={(e: FormEvent) => { e.preventDefault(); if (q) nav(to("/search")); }}>
        <SearchIcon />
        <input type="search" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Search your saved items" placeholder="Look through your saved items" />
        <button type="button" className="kbdhint" aria-label="Open command menu" onClick={() => window.dispatchEvent(new Event(OPEN_MENU))}><kbd>⌘K</kbd></button>
      </form>
      <p>
        <Link to={to("/search")}>Search all papers</Link>
        <Link to={to("/discover")}>Find new papers</Link>
      </p>
    </div>
  );
}

export function useDeskQuery(): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams();
  return [params.get("q") ?? "", (v) => setParams(v ? { q: v } : {}, { replace: true })];
}
