import { Link } from "../lib/router.js";
import { fetchLibraryEntries, fetchWorkbench } from "../api.js";
import { useHidden } from "../lib/useHidden.js";
import { useAsync } from "../lib/useAsync.js";
import { AddLinkForm } from "../components/AddLinkForm.js";
import { DeskSearch, useDeskQuery } from "../components/DeskSearch.js";
import { ItemList } from "../components/ItemList.js";
import { ResumeCard } from "../components/ResumeCard.js";
import { SavedResults } from "../components/SavedResults.js";
import { WeekRhythm } from "../components/WeekRhythm.js";
import { RenewalsStrip } from "../components/RenewalsStrip.js";
import { ReadNextCard } from "../components/ReadNextCard.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

const TOP = 5;

export function Desk() {
  const [wb, reloadWb] = useAsync(fetchWorkbench, "workbench");
  const [lib, reloadLib] = useAsync((s) => fetchLibraryEntries({ sort: "recent" }, s), "library:recent");
  const [q, setQ] = useDeskQuery();
  const reload = (): void => { reloadWb(); reloadLib(); };
  const hidden = useHidden();
  const items = lib.kind === "done" ? lib.data.filter((e) => !hidden.has(e.documentId)) : [];

  const sub =
    wb.kind === "done"
      ? `${wb.data.counts.reading} reading · ${wb.data.counts.unread} to read · ${wb.data.counts.finished} read`
      : "";

  return (
    <>
      <DeskSearch value={q} onChange={setQ} />
      {q.trim() ? (
        lib.kind === "loading" ? <Loading /> : <SavedResults q={q.trim()} items={items} />
      ) : (
        <>
          <div className="desk-head stack">
            <div><h2>Your desk</h2><small>{sub}</small></div>
            <div className="addbox"><AddLinkForm onAdded={reload} /></div>
          </div>

          {wb.kind === "loading" && <Loading />}
          {wb.kind === "error" && <ErrorState message={wb.message} onRetry={reloadWb} />}
          {wb.kind === "done" && (
            <>
              {wb.data.resume ? (
                <ResumeCard resume={wb.data.resume} />
              ) : (
                <Empty>Nothing open yet. <Link to="/search">Find a paper</Link> or paste a link above.</Empty>
              )}
              <ReadNextCard />
              <div className="desk">
                {(wb.data.alsoOpen.length > 0 || wb.data.olderNote) && (
                <section aria-label="Also open">
                  {wb.data.alsoOpen.length > 0 && <h3>Also open</h3>}
                  {wb.data.alsoOpen.map((o) => (
                    <Link key={o.documentId} className="open" to={`/read/${o.documentId}`}>
                      {o.title}
                      {o.percent != null && <small> · {o.percent}%</small>}
                    </Link>
                  ))}
                  {wb.data.olderNote && (
                    <div className="margin">
                      <small>From your margins</small>
                      <p>{wb.data.olderNote.body}</p>
                      <small>{wb.data.olderNote.title}</small>
                    </div>
                  )}
                </section>
                )}
                {wb.data.minutesPerDay.length > 0 && <WeekRhythm days={wb.data.minutesPerDay} streak={wb.data.streakDays} />}
              </div>
            </>
          )}

          <RenewalsStrip />

          <section className="block" aria-label="Your library">
            <div className="blockhead">
              <h2>Your library</h2>
              <Link className="btn small" to="/library">Full library</Link>
            </div>
            {lib.kind === "loading" && <Loading />}
            {lib.kind === "error" && <ErrorState message={lib.message} onRetry={reloadLib} />}
            {lib.kind === "done" && (items.length === 0 ? <Empty>Nothing saved yet.</Empty> : <ItemList items={items.slice(0, TOP)} />)}
          </section>
        </>
      )}
    </>
  );
}
