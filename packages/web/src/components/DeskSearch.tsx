import type { FormEvent } from "react";
import { Link, useSearchParams } from "../lib/router.js";
import { SearchIcon } from "./Icons.js";

/** The bar on top of the desk. Typing filters your own items; the links below go wider. */
export function DeskSearch({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const q = value.trim();
  const to = (path: string): string => (q ? `${path}?q=${encodeURIComponent(q)}` : path);
  return (
    <div className="desksearch">
      <form role="search" onSubmit={(e: FormEvent) => e.preventDefault()}>
        <SearchIcon />
        <input type="search" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Search your saved items" placeholder="Look through your saved items" />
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
