import { useState, type CSSProperties } from "react";

// x, y, tilt, order on the shelf, height on the shelf
const TABS: [string, string, string, string, number, number][] = [
  ["arxiv.org/abs/1706.03762", "2%", "30px", "-7deg", 0, 200],
  ["BERT.pdf (3)", "30%", "110px", "5deg", 1, 170],
  ["that RAG paper??", "62%", "20px", "4deg", 2, 190],
  ["Untitled-1.pdf", "8%", "170px", "3deg", 3, 140],
  ["ColBERT — tab 27", "44%", "180px", "-5deg", 4, 160],
  ["lit review FINAL v2", "68%", "120px", "-3deg", 5, 185],
  ["read later!!", "40%", "70px", "9deg", 6, 130],
];

/** The landing's before and after: a pile of tabs that tidies itself into a shelf. */
export function TabPile() {
  const [tidy, setTidy] = useState(false);
  return (
    <div className="messy">
      <div className={`pile${tidy ? " tidy" : ""}`} aria-hidden="true">
        {TABS.map(([label, x, y, t, i, h]) => (
          <div key={label} className="tab" style={{ "--x": x, "--y": y, "--t": t, "--i": i, "--h": `${h}px` } as CSSProperties}>{label}</div>
        ))}
      </div>
      <div className="tidybar">
        <small aria-live="polite">{tidy ? "Seven papers. Three finished." : "Your research, this morning."}</small>
        <button type="button" aria-pressed={tidy} onClick={() => setTidy((v) => !v)}>{tidy ? "Make a mess again" : "Tidy it up"}</button>
      </div>
    </div>
  );
}
