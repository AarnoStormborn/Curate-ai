import { useState } from "react";
import { useParams } from "../lib/router.js";
import type { Annotation, AnnotationColor, ReaderInfo } from "@curate-ai/shared";
import { fetchReader, setStatus } from "../api.js";
import { useAsync } from "../lib/useAsync.js";
import { useReadingProgress } from "../lib/progress.js";
import { PdfViewer } from "../components/PdfViewer.js";
import { TextView } from "../components/TextView.js";
import { ErrorState, Loading } from "../components/States.js";
import { DocTags } from "../components/DocTags.js";
import { RelatedPapers } from "../components/RelatedPapers.js";
import { NotesPanel } from "../components/NotesPanel.js";
import { SelectionToolbar } from "../components/SelectionToolbar.js";
import { useAnnotations } from "../lib/useAnnotations.js";
import { locateText, type Pending } from "../lib/anchors.js";

function Body({ info }: { info: ReaderInfo }) {
  const [pageCount, setPageCount] = useState<number>();
  const [percent, setPercent] = useState<number | null>(info.percent);
  const [status, setLocalStatus] = useState(info.status);
  const [statusErr, setStatusErr] = useState(false);
  const notes = useAnnotations(info.document.id);
  const [pending, setPending] = useState<Pending | null>(null);
  const [pageNow, setPageNow] = useState<number | null>(null);
  const [showNotes, setShowNotes] = useState(true);
  const [focus, setFocus] = useState<{ id: string; tick: number } | null>(null);
  const [commentOn, setCommentOn] = useState<string | null>(null);
  const text = info.text ?? "";
  const unanchored = new Set(
    info.mode === "text" ? notes.items.filter((a) => !a.parentId && a.anchor?.type === "text" && !locateText(text, a.anchor)).map((a) => a.id) : [],
  );
  const [picked, setPicked] = useState<string | null>(null);
  const jump = (a: Annotation): void => { setPicked(a.id); setFocus({ id: a.id, tick: Date.now() }); };

  const pick = async (color: AnnotationColor, comment: boolean): Promise<void> => {
    if (!pending) return;
    const anchor = pending.anchor;
    setPending(null);
    getSelection()?.removeAllRanges();
    const a = await notes.add({ kind: "highlight", color, anchor });
    if (a && comment) { setShowNotes(true); setCommentOn(a.id); }
  };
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
      <div className="row" style={{ justifyContent: "space-between" }}>
        <small>{meta}</small>
        <button type="button" className="link" aria-pressed={!showNotes} onClick={() => setShowNotes((v) => !v)}>{showNotes ? "Hide notes" : "Show notes"}</button>
      </div>
      <div className={`reader${showNotes ? "" : " solo"}`}>
      <div className="readerbody">
      {info.mode === "pdf" && info.pdfUrl && (
        <PdfViewer url={info.pdfUrl} sourceUrl={d.url} pagesRead={info.pagesRead} initial={info.lastPosition}
          onPageVisible={prog.pageVisible} onPosition={prog.setPosition} onPageCount={setPageCount}
          onPage={setPageNow} annotations={notes.items} onSelect={setPending} focus={focus} />
      )}
      {info.mode === "text" && <TextView text={info.text ?? ""} initial={info.lastPosition} onScroll={prog.setScroll} annotations={notes.items} onSelect={setPending} focus={focus} onPickNote={setPicked} />}
      {info.mode === "external" && (
        <div className="state">
          <p>This one can't be shown here.</p>
          {d.url && <a className="btn primary" href={d.url} target="_blank" rel="noopener noreferrer">Open the source ↗</a>}
        </div>
      )}
      </div>
      {showNotes && <div className="side"><NotesPanel notes={notes} title={d.title} pageNow={info.mode === "pdf" ? pageNow : null} selectedId={picked} focusId={commentOn} onJump={jump} unanchored={unanchored} /><DocTags docId={d.id} /><RelatedPapers docId={d.id} /></div>}
      </div>
      {pending && <SelectionToolbar pending={pending} onPick={(c, k) => void pick(c, k)} />}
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
