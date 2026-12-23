const MAX = 40;

/** One segment per page (bucketed above 40 pages): filled = read, dark = where you are. */
export function PageStrip({ pageCount, pagesRead, current, small = false }: { pageCount: number; pagesRead: number[]; current?: number | null; small?: boolean }) {
  if (pageCount < 2) return null;
  const n = Math.min(pageCount, MAX);
  const per = pageCount / n;
  const read = new Set(pagesRead);
  const segs = Array.from({ length: n }, (_, i) => {
    const from = Math.floor(i * per) + 1;
    const to = Math.max(from, Math.floor((i + 1) * per));
    let r = false;
    for (let p = from; p <= to && !r; p++) r = read.has(p);
    const now = current != null && current >= from && current <= to;
    return { r, now };
  });
  return (
    <div className={`pages${small ? " small" : ""}`} role="img" aria-label={`${read.size} of ${pageCount} pages read`}>
      {segs.map((s, i) => <i key={i} className={s.now ? "now" : s.r ? "r" : ""} />)}
    </div>
  );
}
