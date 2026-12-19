import { Worker } from "node:worker_threads";

export interface PdfText {
  pages: number;
  text: string;
}

export type PdfExtractor = (bytes: Uint8Array) => Promise<PdfText | null>;

export interface ExtractLimits {
  timeoutMs: number;
  memoryMb: number;
  maxPages: number;
  maxChars: number;
}

export const DEFAULT_LIMITS: ExtractLimits = { timeoutMs: 45_000, memoryMb: 384, maxPages: 400, maxChars: 600_000 };

/** Tidy extracted text: join hyphenated line breaks, collapse runs of space and blank lines, cap the length. */
export function cleanText(raw: string, maxChars: number): string {
  return raw
    .replace(/\u0000/g, "")
    .replace(/(\w)-\n(\w)/g, "$1$2")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
}

// Under tsx the worker is a .ts file beside this one; in the built bundle it is dist/pdf-worker.js beside index.js.
function workerUrl(): URL {
  const here = import.meta.url;
  return here.endsWith(".ts") ? new URL("./worker.ts", here) : new URL("./pdf-worker.js", here);
}

/**
 * Extract text in a separate thread with its own memory ceiling and a hard timeout.
 * Returns null when the file has no usable text (a scan, or a broken file). Never throws on bad input.
 */
export function extractPdfText(bytes: Uint8Array, limits: ExtractLimits = DEFAULT_LIMITS): Promise<PdfText | null> {
  return new Promise((resolve) => {
    let done = false;
    const worker = new Worker(workerUrl(), {
      workerData: { data: bytes, maxPages: limits.maxPages },
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb, maxYoungGenerationSizeMb: 32 },
    });
    const finish = (value: PdfText | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), limits.timeoutMs);
    worker.once("message", (m: { ok: boolean; pages?: number; text?: string }) => {
      if (!m.ok) return finish(null);
      const text = cleanText(m.text ?? "", limits.maxChars);
      finish({ pages: m.pages ?? 0, text });
    });
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}
