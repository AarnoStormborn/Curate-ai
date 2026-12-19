// Runs inside a worker thread. Parses one PDF and sends back its text, nothing else.
// A hostile or broken file can only exhaust this thread's own limits; the server terminates it.
import { parentPort, workerData } from "node:worker_threads";
import { getDocumentProxy } from "unpdf";

async function main(): Promise<void> {
  const { data, maxPages } = workerData as { data: Uint8Array; maxPages: number };
  const pdf = await getDocumentProxy(data, { disableFontFace: true });
  try {
    const pages = Math.min(pdf.numPages, maxPages);
    const out: string[] = [];
    // One page at a time, so a huge document never builds one giant structure.
    for (let i = 1; i <= pages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      out.push(content.items.map((it) => ("str" in it ? it.str + ("hasEOL" in it && it.hasEOL ? "\n" : " ") : "")).join(""));
      page.cleanup();
    }
    parentPort!.postMessage({ ok: true, pages: pdf.numPages, text: out.join("\n\n") });
  } finally {
    await pdf.loadingTask.destroy();
  }
}

main().catch((err: unknown) => parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : "failed" }));
