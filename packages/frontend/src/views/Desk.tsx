import { Link } from "react-router";
import { fetchLibrary, fetchWorkbench } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { AddLinkForm } from "../components/AddLinkForm.js";
import { ResumeCard } from "../components/ResumeCard.js";
import { WeekRhythm } from "../components/WeekRhythm.js";
import { RenewalsStrip } from "../components/RenewalsStrip.js";
import { ReadNextCard } from "../components/ReadNextCard.js";
import { Shelf } from "../components/Shelf.js";
import { Empty, ErrorState, Loading } from "../components/States.js";

export function Desk() {
  const [wb, reloadWb] = useAsync(fetchWorkbench);
  const [lib, reloadLib] = useAsync(fetchLibrary);
  const reload = (): void => { reloadWb(); reloadLib(); };

  const sub =
    wb.kind === "done"
      ? `${wb.data.counts.reading} reading · ${wb.data.counts.unread} to read · ${wb.data.counts.finished} read`
      : "";

  return (
    <>
      <div className="desk-head">
        <div><h2>Your desk</h2><small>{sub}</small></div>
        <div style={{ flex: 1, maxWidth: 380 }}><AddLinkForm onAdded={reload} /></div>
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
            {wb.data.minutesPerDay.length > 0 && <WeekRhythm days={wb.data.minutesPerDay} streak={wb.data.streakDays} />}
          </div>
        </>
      )}

      <RenewalsStrip />
      <div style={{ marginTop: 40 }}>
        {lib.kind === "error" && <ErrorState message={lib.message} onRetry={reloadLib} />}
        {lib.kind === "done" && lib.data.items.length > 0 && <Shelf items={lib.data.items} />}
      </div>
    </>
  );
}
