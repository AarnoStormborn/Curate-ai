import { useState } from "react";
import { useParams } from "react-router";
import type { ReaderInfo } from "@curate-ai/shared";
import { fetchReader, setStatus } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { useReadingProgress } from "../lib/progress.js";
import { PdfViewer } from "../components/PdfViewer.js";
import { TextView } from "../components/TextView.js";
import { ErrorState, Loading } from "../components/States.js";

function Body({ info }: { info: ReaderInfo }) {
  const [pageCount, setPageCount] = useState<number>();
  const [percent, setPercent] = useState<number | null>(info.percent);
  const [status, setLocalStatus] = useState(info.status);
  const [statusErr, setStatusErr] = useState(false);
  const prog = useReadingProgress(info.document.id, pageCount, (r) => setPercent(r.percent));
  const d = info.document;

  const markRead = async (): Promise<void> => {
    setStatusErr(false);
    try {
      await setStatus(d.id, "finished");
      setLocalStatus("finished");
    } catch {
      setStatusErr(true);
    }
  };

  const meta = [d.authors.slice(0, 3).join(", "), d.year ?? "", percent != null ? `${percent}% read` : ""].filter(Boolean).join(" · ");
  return (
    <>
      <h2 style={{ margin: "8px 0" }}>{d.title}</h2>
      <small>{meta}</small>
      {info.mode === "pdf" && info.pdfUrl && (
        <PdfViewer url={info.pdfUrl} sourceUrl={d.url} pagesRead={info.pagesRead} initial={info.lastPosition}
          onPageVisible={prog.pageVisible} onPosition={prog.setPosition} onPageCount={setPageCount} />
      )}
      {info.mode === "text" && <TextView text={info.text ?? ""} initial={info.lastPosition} onScroll={prog.setScroll} />}
      {info.mode === "external" && (
        <div className="state">
          <p>This one can't be shown here.</p>
          {d.url && <a className="btn primary" href={d.url} target="_blank" rel="noopener noreferrer">Open the source ↗</a>}
        </div>
      )}
      <div className="row" style={{ marginTop: 16, justifyContent: "space-between" }}>
        <small role="status">{statusErr ? "Couldn't update. Try again." : status === "finished" ? "Marked as read" : ""}</small>
        {status !== "finished" && <button type="button" className="linkbtn" onClick={() => void markRead()}>Mark as read</button>}
      </div>
    </>
  );
}

export function Reader() {
  const { docId = "" } = useParams();
  const [state, reload] = useAsync((s) => fetchReader(docId, s));
  if (state.kind === "loading") return <Loading />;
  if (state.kind === "error") return <ErrorState message={state.message === "not_found" ? "We couldn't find that paper." : state.message} onRetry={reload} />;
  return <Body key={docId} info={state.data} />;
}
