import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Annotation, ReadingPosition } from "@curate-ai/shared";
import { pdfSelection, type Pending } from "../lib/anchors.js";
import { HighlightLayer } from "./HighlightLayer.js";
import "pdfjs-dist/web/pdf_viewer.css";
import { loadPdf, renderPage } from "../lib/pdf.js";
import { PageStrip } from "./PageStrip.js";
import { ErrorState, Loading } from "./States.js";

interface Props {
  url: string;
  sourceUrl?: string | null;
  pagesRead: number[];
  initial: ReadingPosition | null;
  onPageVisible: (page: number, visible: boolean) => void;
  onPosition: (p: { page: number; offset: number }) => void;
  onPageCount: (n: number) => void;
  onPage: (n: number) => void;
  annotations: Annotation[];
  onSelect: (p: Pending | null) => void;
  /** Scroll to and flash this annotation; `tick` lets the same one be requested again. */
  focus: { id: string; tick: number } | null;
}

export function PdfViewer({ url, sourceUrl, pagesRead, initial, onPageVisible, onPageCount, onPosition, onPage, annotations, onSelect, focus }: Props) {
  const view = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [err, setErr] = useState(false);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [dim, setDim] = useState(false);
  const [baseSize, setBaseSize] = useState<{ w: number; h: number } | null>(null);
  const cbs = useRef({ onPageVisible, onPosition, onPage });
  cbs.current = { onPageVisible, onPosition, onPage };

  useEffect(() => {
    let live = true;
    setDoc(null); setErr(false);
    loadPdf(url)
      .then(async (d) => {
        if (!live) return;
        const p1 = await d.getPage(1);
        const vp = p1.getViewport({ scale: 1 });
        setBaseSize({ w: vp.width, h: vp.height });
        setDoc(d);
        onPageCount(d.numPages);
      })
      .catch(() => live && setErr(true));
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  const width = Math.min((view.current?.clientWidth ?? 800) - 28, 1100) * zoom;
  const scale = baseSize ? width / baseSize.w : 1;
  const height = baseSize ? baseSize.h * scale : 0;

  useEffect(() => {
    const root = view.current;
    if (!doc || !root || !baseSize) return;
    const drawn = new Set<Element>();
    const draw = new IntersectionObserver((es) => es.forEach((e) => {
      if (e.isIntersecting && !drawn.has(e.target)) {
        drawn.add(e.target);
        void renderPage(doc, Number((e.target as HTMLElement).dataset.n), e.target as HTMLElement, scale).catch(() => drawn.delete(e.target));
      }
    }), { root, rootMargin: "600px" });
    const seen = new IntersectionObserver((es) => es.forEach((e) => {
      const n = Number((e.target as HTMLElement).dataset.n);
      cbs.current.onPageVisible(n, e.isIntersecting);
      if (e.isIntersecting) {
        setPage(n);
        cbs.current.onPage(n);
        const box = e.target.getBoundingClientRect();
        const top = root.getBoundingClientRect().top;
        cbs.current.onPosition({ page: n, offset: Math.min(1, Math.max(0, (top - box.top) / box.height)) });
      }
    }), { root, threshold: 0.5 });
    const boxes = root.querySelectorAll<HTMLElement>(".pg-pdf");
    boxes.forEach((b) => { draw.observe(b); seen.observe(b); });
    return () => { draw.disconnect(); seen.disconnect(); };
  }, [doc, baseSize, scale]);

  // Resume where the reader left off (once the pages have their size).
  const resumed = useRef(false);
  useEffect(() => {
    if (!doc || !baseSize || resumed.current || !view.current) return;
    resumed.current = true;
    if (initial && "page" in initial) {
      const box = view.current.querySelector<HTMLElement>(`.pg-pdf[data-n="${initial.page}"]`);
      if (box) view.current.scrollTop = box.offsetTop - 14 + initial.offset * box.offsetHeight;
    }
  }, [doc, baseSize, initial]);

  useEffect(() => {
    if (!focus || !view.current) return;
    const els = [...view.current.querySelectorAll<HTMLElement>(`.hl[data-id="${CSS.escape(focus.id)}"]`)];
    const a = annotations.find((x) => x.id === focus.id);
    if (els[0]) {
      view.current.scrollTo({ top: (els[0].closest<HTMLElement>(".pg-pdf")?.offsetTop ?? 0) + els[0].offsetTop - 80, behavior: "smooth" });
      els.forEach((e) => { e.classList.add("flash"); setTimeout(() => e.classList.remove("flash"), 1200); });
    } else if (a?.anchor?.type === "pdf") {
      const box = view.current.querySelector<HTMLElement>(`.pg-pdf[data-n="${a.anchor.page}"]`);
      if (box) view.current.scrollTo({ top: box.offsetTop - 14, behavior: "smooth" });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  const goPage = (n: number): void => {
    const box = view.current?.querySelector<HTMLElement>(`.pg-pdf[data-n="${n}"]`);
    if (box && view.current) view.current.scrollTo({ top: box.offsetTop - 14 });
  };

  if (err) return <ErrorState message="Couldn't load the PDF. Check your connection, or open it at the source." />;
  if (!doc || !baseSize) return <Loading label="Loading the paper…" />;

  const n = doc.numPages;
  return (
    <div>
      <div className="viewbar" role="toolbar" aria-label="PDF controls">
        <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => goPage(page - 1)}>‹</button>
        <small>{page} / {n}</small>
        <button type="button" aria-label="Next page" disabled={page >= n} onClick={() => goPage(page + 1)}>›</button>
        <button type="button" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}>−</button>
        <button type="button" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(2.5, +(z + 0.25).toFixed(2)))}>+</button>
        <button type="button" aria-pressed={dim} onClick={() => setDim((d) => !d)}>Dim</button>
        {sourceUrl && <a className="btn" href={sourceUrl} target="_blank" rel="noopener noreferrer">Source ↗</a>}
      </div>
      <PageStrip pageCount={n} pagesRead={pagesRead} current={page} />
      <div ref={view} className={`pdf${dim ? " dim" : ""}`} tabIndex={0} aria-label="PDF of the paper"
        onMouseUp={() => onSelect(pdfSelection(getSelection()))} onKeyUp={() => onSelect(pdfSelection(getSelection()))} onMouseDown={() => onSelect(null)}>
        {Array.from({ length: n }, (_, i) => (
          <div key={i} className="pg-pdf" data-n={i + 1} style={{ width, height }}>
            <HighlightLayer page={i + 1} items={annotations} />
          </div>
        ))}
      </div>
    </div>
  );
}
