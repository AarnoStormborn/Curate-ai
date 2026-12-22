import type { PDFDocumentProxy } from "pdfjs-dist";

/** pdf.js is large; load it only when a PDF is opened. Isolated here so tests can mock it. */
export async function loadPdf(url: string): Promise<PDFDocumentProxy> {
  const pdfjs = await import("pdfjs-dist");
  const workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
  return pdfjs.getDocument({ url }).promise;
}

export async function renderPage(doc: PDFDocumentProxy, n: number, box: HTMLElement, scale: number): Promise<void> {
  const pdfjs = await import("pdfjs-dist");
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale });
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  const text = document.createElement("div");
  text.className = "textLayer";
  canvas.width = Math.floor(vp.width * dpr);
  canvas.height = Math.floor(vp.height * dpr);
  box.style.setProperty("--scale-factor", String(scale));
  box.style.setProperty("--total-scale-factor", String(scale));
  box.querySelectorAll(":scope > canvas, :scope > .textLayer").forEach((n) => n.remove());
  box.prepend(canvas, text);
  await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined }).promise;
  await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport: vp }).render();
}
