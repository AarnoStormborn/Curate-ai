import { useState, type FormEvent } from "react";

export function SearchBar({ initial, onSubmit }: { initial: string; onSubmit: (q: string) => void }) {
  const [value, setValue] = useState(initial);
  const go = (e: FormEvent): void => {
    e.preventDefault();
    const q = value.trim();
    if (q) onSubmit(q);
  };
  return (
    <form className="row" style={{ flexWrap: "nowrap" }} onSubmit={go} role="search">
      <input value={value} onChange={(e) => setValue(e.target.value)} aria-label="Search" placeholder="Search papers and sources" autoFocus />
      <button className="primary" type="submit" disabled={!value.trim()}>Search</button>
    </form>
  );
}
