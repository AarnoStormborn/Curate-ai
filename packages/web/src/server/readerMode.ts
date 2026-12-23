/** Decide how the app should open a document. Pure, so every case is easy to test. */
const ARXIV = /arxiv\.org\/(?:abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?)/i;

export function readerMode(
  doc: { url: string | null; content: string; metadata: Record<string, unknown> },
  file: { id: string } | null,
): { mode: "pdf" | "text" | "external"; pdfUrl?: string; fileId?: string; url?: string | null } {
  if (file) return { mode: "pdf", fileId: file.id, pdfUrl: `/api/files/${file.id}` };
  // arXiv is the one host known to let the browser load its PDFs directly.
  const arxivId = (doc.metadata.arxivId as string | undefined) ?? (doc.url ? ARXIV.exec(doc.url)?.[1] : undefined);
  if (arxivId) return { mode: "pdf", pdfUrl: `https://arxiv.org/pdf/${arxivId}`, url: doc.url };
  const linkOnly = doc.metadata.linkOnly === true;
  if (linkOnly || !doc.content.trim()) return { mode: "external", url: (doc.metadata.pdfUrl as string | undefined) ?? doc.url };
  return { mode: "text", url: doc.url };
}
