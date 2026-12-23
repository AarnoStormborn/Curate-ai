export const SOURCES = [
  { value: "", label: "All" },
  { value: "arxiv", label: "arXiv" },
  { value: "rss", label: "Blogs and news" },
  { value: "reddit", label: "Reddit" },
] as const;

export function SourceChips({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="row" role="group" aria-label="Source" style={{ marginTop: 12 }}>
      {SOURCES.map((s) => (
        <button key={s.value} type="button" className="chip" aria-pressed={value === s.value} onClick={() => onChange(s.value)}>
          {s.label}
        </button>
      ))}
    </div>
  );
}
