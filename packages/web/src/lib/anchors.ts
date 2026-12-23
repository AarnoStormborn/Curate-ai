import type { Annotation, AnnotationAnchor } from "@curate-ai/shared";

const CONTEXT = 30;
const MAX_QUOTE = 2000;

export interface Pending {
  anchor: AnnotationAnchor;
  /** Viewport position for the selection toolbar. */
  x: number;
  y: number;
}

/** Selection inside one PDF page's text layer -> anchor with rects normalised to that page. */
export function pdfSelection(sel: Selection | null): Pending | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  const start = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
  const box = start?.closest<HTMLElement>(".pg-pdf");
  const quote = sel.toString().replace(/\s+/g, " ").trim().slice(0, MAX_QUOTE);
  if (!box || !quote) return null;
  const b = box.getBoundingClientRect();
  if (b.width === 0 || b.height === 0) return null;
  const rects = [...range.getClientRects()]
    .filter((r) => r.width > 1 && r.height > 1 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)
    .map((r) => ({ x: (r.left - b.left) / b.width, y: (r.top - b.top) / b.height, w: r.width / b.width, h: r.height / b.height }));
  if (rects.length === 0) return null;
  const last = range.getBoundingClientRect();
  return { anchor: { type: "pdf", page: Number(box.dataset.n), quote, prefix: "", suffix: "", rects }, x: last.left + last.width / 2, y: last.top };
}

/** Selection inside the text view -> character offsets into the article's plain text. */
export function textSelection(sel: Selection | null, root: HTMLElement, full: string): Pending | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
  const offsetOf = (node: Node, offset: number): number | null => {
    const p = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>("[data-start]");
    if (!p) return null;
    const r = document.createRange();
    r.selectNodeContents(p);
    r.setEnd(node, offset);
    return Number(p.dataset.start) + r.toString().length;
  };
  const start = offsetOf(range.startContainer, range.startOffset);
  const end = offsetOf(range.endContainer, range.endOffset);
  if (start == null || end == null || end <= start) return null;
  const rect = range.getBoundingClientRect();
  return { anchor: textAnchor(full, start, end), x: rect.left + rect.width / 2, y: rect.top };
}

export function textAnchor(full: string, start: number, end: number): AnnotationAnchor {
  return {
    type: "text",
    quote: full.slice(start, end).slice(0, MAX_QUOTE),
    prefix: full.slice(Math.max(0, start - CONTEXT), start),
    suffix: full.slice(end, end + CONTEXT),
    start,
    end,
  };
}

/** Where a text anchor now sits: the saved offsets if they still match, else the quote with its context. null = unanchored. */
export function locateText(full: string, a: Extract<AnnotationAnchor, { type: "text" }>): [number, number] | null {
  if (full.slice(a.start, a.end) === a.quote) return [a.start, a.end];
  let i = full.indexOf(a.prefix + a.quote + a.suffix);
  if (i >= 0) return [i + a.prefix.length, i + a.prefix.length + a.quote.length];
  i = full.indexOf(a.quote);
  return i >= 0 ? [i, i + a.quote.length] : null;
}

/** Reading order: PDF by page then position, text by offset, whole-document notes last. */
export function sortNotes(roots: Annotation[]): Annotation[] {
  const key = (a: Annotation): [number, number] => {
    const x = a.anchor;
    if (!x) return [Infinity, 0];
    if (x.type === "pdf") return [x.page, x.rects[0]?.y ?? 0];
    return [0, x.start];
  };
  return [...roots].sort((p, q) => {
    const [a1, a2] = key(p), [b1, b2] = key(q);
    return a1 - b1 || a2 - b2 || p.createdAt.localeCompare(q.createdAt);
  });
}

export function notesToMarkdown(title: string, items: Annotation[]): string {
  const roots = sortNotes(items.filter((a) => !a.parentId));
  const lines = [`# Notes on ${title}`, ""];
  for (const a of roots) {
    const page = a.anchor?.type === "pdf" ? ` (p. ${a.anchor.page})` : "";
    const quote = a.anchor?.quote.trim();
    if (quote) lines.push(`> ${quote.replace(/\n+/g, " ")}${page}`, "");
    else if (page) lines.push(`**Page ${(a.anchor as { page: number }).page}**`, "");
    if (a.bodyMd.trim()) lines.push(a.bodyMd.trim(), "");
    for (const r of items.filter((c) => c.parentId === a.id)) lines.push(`- ${r.bodyMd.trim()}`);
    if (items.some((c) => c.parentId === a.id)) lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}
