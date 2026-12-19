import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { cleanText, extractPdfText, type PdfExtractor } from "../src/pdf/extract.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";

/** A one-page PDF with real text, built by hand (offsets are recomputed so the file is well formed). */
function pdfWith(text: string): Buffer {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
  objs[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const BODY = "Quokkas are small marsupials found on Rottnest Island. ".repeat(8);

function multipart(file: Buffer, name = "p.pdf"): { body: Buffer; headers: Record<string, string> } {
  const b = "----t" + Math.random().toString(16).slice(2);
  const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`), file, Buffer.from(`\r\n--${b}--\r\n`)]);
  return { body, headers: { "content-type": `multipart/form-data; boundary=${b}` } };
}

async function setup(extractor: PdfExtractor) {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig();
  const search = createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 });
  const app = buildApp({ db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "ex-"))), search, ingest: createIngestService(db, embedder, config), pdfExtractor: extractor });
  await app.ready();
  const cookie = signInCookie(db, "alice@example.com");
  const uid = (db.prepare("SELECT id FROM users WHERE email = ?").get("alice@example.com") as { id: string }).id;
  const upload = async (file: Buffer, as = cookie) => {
    const m = multipart(file);
    return app.inject({ method: "POST", url: "/api/documents/upload", payload: m.body, headers: { ...m.headers, cookie: as } });
  };
  const waitJobs = async () => { for (let i = 0; i < 50; i++) { const n = (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE status IN ('queued','running')").get() as { n: number }).n; if (!n) return; await new Promise((r) => setTimeout(r, 20)); } };
  return { db, app, cookie, uid, upload, search, waitJobs };
}

describe("cleanText", () => {
  it("joins hyphenated breaks, collapses space, caps length and strips nulls", () => {
    expect(cleanText("retrie-\nval   works\u0000\n\n\n\nnext", 100)).toBe("retrieval works\n\nnext");
    expect(cleanText("x".repeat(50), 10)).toHaveLength(10);
  });
});

describe("the real worker", () => {
  it("reads text out of a PDF", async () => {
    const r = await extractPdfText(pdfWith("Hello extraction world"));
    expect(r?.pages).toBe(1);
    expect(r?.text).toContain("Hello extraction world");
  }, 30_000);
  it("returns null for junk, empty input and a file that is not a PDF", async () => {
    expect(await extractPdfText(Buffer.from("not a pdf at all"))).toBeNull();
    expect(await extractPdfText(new Uint8Array(0))).toBeNull();
  }, 30_000);
  it("is stopped by the time limit", async () => {
    const t0 = Date.now();
    expect(await extractPdfText(pdfWith("x"), { timeoutMs: 1, memoryMb: 384, maxPages: 5, maxChars: 1000 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 30_000);
});

describe("extraction after upload", () => {
  it("makes the PDF's text searchable, privately", async () => {
    const { upload, search, uid, waitJobs, db } = await setup(async () => ({ pages: 3, text: BODY }));
    const up = await upload(pdfWith("x"));
    expect(up.statusCode, up.body).toBe(201);
    const id = up.json().documentId as string;
    await waitJobs();
    const mine = await search.search({ q: "quokkas Rottnest", mode: "bm25", limit: 5 }, uid);
    expect(mine.results.map((r) => r.documentId)).toContain(id);
    expect((await search.search({ q: "quokkas Rottnest", mode: "bm25", limit: 5 }, null)).results).toHaveLength(0);
    const doc = db.prepare("SELECT metadata, summary FROM documents WHERE id = ?").get(id) as { metadata: string; summary: string };
    expect(JSON.parse(doc.metadata)).toMatchObject({ textExtracted: true, pages: 3 });
    expect(doc.summary.length).toBeGreaterThan(20);
    expect((db.prepare("SELECT COUNT(*) AS n FROM document_chunks WHERE document_id = ?").get(id) as { n: number }).n).toBeGreaterThan(0);
  });

  it("keeps a scan as title-only and says so", async () => {
    const { upload, waitJobs, db } = await setup(async () => null);
    const id = (await upload(pdfWith("x"))).json().documentId as string;
    await waitJobs();
    expect(JSON.parse((db.prepare("SELECT metadata FROM documents WHERE id = ?").get(id) as { metadata: string }).metadata).textExtracted).toBe(false);
    expect((db.prepare("SELECT status FROM jobs ORDER BY created_at DESC LIMIT 1").get() as { status: string }).status).toBe("succeeded");
  });

  it("can be run again, and only for your own uploads", async () => {
    let calls = 0;
    const { app, upload, cookie, waitJobs, db } = await setup(async () => { calls++; return { pages: 1, text: BODY }; });
    const id = (await upload(pdfWith("x"))).json().documentId as string;
    await waitJobs();
    const again = await app.inject({ method: "POST", url: `/api/documents/${id}/extract`, headers: { cookie } });
    expect(again.statusCode).toBe(202);
    await waitJobs();
    expect(calls).toBe(2);
    expect((db.prepare("SELECT COUNT(*) AS n FROM document_chunks WHERE document_id = ?").get(id) as { n: number }).n).toBeGreaterThan(0);
    const bob = signInCookie(db, "bob@example.com");
    expect((await app.inject({ method: "POST", url: `/api/documents/${id}/extract`, headers: { cookie: bob } })).statusCode).toBe(404);
    const link = db.prepare("INSERT INTO documents (id, owner_id, title, source, source_type, content) VALUES ('l1', (SELECT id FROM users WHERE email='alice@example.com'), 't', 's', 'manual', 'c')").run();
    void link;
    expect((await app.inject({ method: "POST", url: "/api/documents/l1/extract", headers: { cookie } })).statusCode).toBe(409);
    expect((await app.inject({ method: "POST", url: `/api/documents/${id}/extract` })).statusCode).toBe(401);
  });

  it("does not fail the upload when the extractor crashes", async () => {
    const { upload, waitJobs, db } = await setup(async () => { throw new Error("boom"); });
    const up = await upload(pdfWith("x"));
    expect(up.statusCode).toBe(201);
    await waitJobs();
    expect((db.prepare("SELECT status FROM jobs ORDER BY created_at DESC LIMIT 1").get() as { status: string }).status).toBe("failed");
  });
});
