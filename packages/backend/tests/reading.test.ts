import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore, FileStoreError } from "../src/storage/file-store.js";
import { applyProgress, type ProgressState } from "../src/services/library.js";
import { parseRange } from "../src/routes/files.js";
import { readerMode } from "../src/routes/reading.js";
import type { Config } from "../src/config.js";

const PDF = (extra = "") => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n${extra}\n%%EOF\n`);
const NOW = "2026-01-01T00:00:00.000Z";

/** A multipart/form-data body. Fields come first, as the upload route expects. */
function form(fields: Record<string, string>, file?: { name: string; content: Buffer; type?: string }) {
  const boundary = "----curate" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type ?? "application/pdf"}\r\n\r\n`), file.content, Buffer.from("\r\n"));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function setup(overrides: Partial<Config> = {}) {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const dir = mkdtempSync(join(tmpdir(), "curate-files-"));
  const config = testConfig({ ADMIN_EMAILS: "admin@example.com", ...overrides });
  const app = buildApp({
    db, embedder, config, logger: false, files: createLocalFileStore(dir),
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const as = (cookie?: string) => {
    const h = cookie ? { cookie } : {};
    return {
      get: (url: string, headers: Record<string, string> = {}) => app.inject({ method: "GET", url, headers: { ...h, ...headers } }),
      post: (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers: h }),
      put: (url: string) => app.inject({ method: "PUT", url, headers: h }),
      patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, payload, headers: h }),
      del: (url: string) => app.inject({ method: "DELETE", url, headers: h }),
      upload: (f: ReturnType<typeof form>, url = "/api/documents/upload") =>
        app.inject({ method: "POST", url, payload: f.payload, headers: { ...h, "content-type": f.contentType } }),
    };
  };
  return { app, db, dir, alice: as(signInCookie(db, "alice@example.com")), bob: as(signInCookie(db, "bob@example.com")), admin: as(signInCookie(db, "admin@example.com")), anon: as() };
}
type Client = Awaited<ReturnType<typeof setup>>["alice"];
const uploadPdf = async (c: Client, name = "paper.pdf", content = PDF(), fields: Record<string, string> = {}) => {
  const res = await c.upload(form(fields, { name, content }));
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { documentId: string; fileId: string; bytes: number };
};

describe("applyProgress (pure rules)", () => {
  const fresh: ProgressState = { status: "unread", statusManual: false, percent: 0, pages: [], pageCount: null, startedAt: null, finishedAt: null };
  it("first event moves unread to reading", () => {
    const s = applyProgress(fresh, { pageCount: 10, pagesRead: [1] }, false, NOW);
    expect(s).toMatchObject({ status: "reading", percent: 10, startedAt: NOW, finishedAt: null });
  });
  it("percent is distinct pages over page count and merges sets", () => {
    let s = applyProgress(fresh, { pageCount: 8, pagesRead: [1, 2, 2, 3] }, false, NOW);
    s = applyProgress(s, { pagesRead: [3, 4] }, false, NOW);
    expect(s.pages).toEqual([1, 2, 3, 4]);
    expect(s.percent).toBe(50);
  });
  it("ignores pages beyond the page count", () => {
    expect(applyProgress(fresh, { pageCount: 5, pagesRead: [1, 99] }, false, NOW).pages).toEqual([1]);
  });
  it("never decreases percent", () => {
    let s = applyProgress(fresh, { position: { scroll: 0.8 } }, false, NOW);
    s = applyProgress(s, { position: { scroll: 0.1 } }, false, NOW);
    expect(s.percent).toBe(80);
  });
  it("finishes at 90 percent and keeps finishedAt", () => {
    let s = applyProgress(fresh, { pageCount: 10, pagesRead: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, false, NOW);
    expect(s).toMatchObject({ status: "finished", percent: 90, finishedAt: NOW });
    s = applyProgress(s, { pagesRead: [10] }, false, "2026-02-02T00:00:00.000Z");
    expect(s.finishedAt).toBe(NOW);
  });
  it("a manual status is never overridden", () => {
    const manual = { ...fresh, status: "unread" as const, statusManual: true };
    expect(applyProgress(manual, { pageCount: 2, pagesRead: [1, 2] }, false, NOW)).toMatchObject({ status: "unread", percent: 100 });
  });
  it("link-only items are untouched", () => {
    expect(applyProgress({ ...fresh, percent: null }, { pageCount: 2, pagesRead: [1, 2] }, true, NOW)).toEqual({ ...fresh, percent: null });
  });
});

describe("parseRange", () => {
  it.each([
    ["bytes=0-9", 100, { start: 0, end: 9 }], ["bytes=90-", 100, { start: 90, end: 99 }], ["bytes=-10", 100, { start: 90, end: 99 }],
    ["bytes=0-999", 100, { start: 0, end: 99 }], ["bytes=-500", 100, { start: 0, end: 99 }],
  ])("%s of %i", (h, size, want) => expect(parseRange(h, size)).toEqual(want));
  it.each(["bytes=100-", "bytes=9-5", "bytes=-0", "bytes=-", "bytes=0-1,5-6", "items=0-1", "bytes=a-b"])("rejects %s", (h) =>
    expect(parseRange(h, 100)).toBe("invalid"));
  it("no header means no range", () => expect(parseRange(undefined, 100)).toBeNull());
});

describe("readerMode", () => {
  it("own upload wins and is served from this backend", () =>
    expect(readerMode({ url: null, content: "t", metadata: {} }, { id: "f1" })).toEqual({ mode: "pdf", fileId: "f1", fileUrl: "/api/files/f1" }));
  it("arXiv papers load from arXiv, by metadata or by URL", () => {
    expect(readerMode({ url: "https://arxiv.org/abs/1706.03762", content: "x", metadata: { arxivId: "1706.03762" } }, null)).toMatchObject({ mode: "pdf", pdfUrl: "https://arxiv.org/pdf/1706.03762" });
    expect(readerMode({ url: "https://arxiv.org/abs/2005.11401v2", content: "x", metadata: {} }, null)).toMatchObject({ mode: "pdf", pdfUrl: "https://arxiv.org/pdf/2005.11401" });
  });
  it("other PDF links and link-only items open externally", () => {
    expect(readerMode({ url: "https://f.example/p.pdf", content: "t", metadata: { linkOnly: true, pdfUrl: "https://f.example/p.pdf" } }, null)).toMatchObject({ mode: "external", url: "https://f.example/p.pdf" });
    expect(readerMode({ url: "https://x.example", content: "title", metadata: { linkOnly: true } }, null)).toMatchObject({ mode: "external" });
  });
  it("pages with extracted text open as text", () =>
    expect(readerMode({ url: "https://blog.example/p", content: "real article text", metadata: { kind: "webpage" } }, null)).toMatchObject({ mode: "text" }));
});

describe("local file store", () => {
  const src = async function* (...chunks: Buffer[]) { for (const c of chunks) yield c; };
  it("round-trips, hashes and supports ranges", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fs-"));
    const store = createLocalFileStore(dir);
    const r = await store.put("u1/abc", src(Buffer.from("hello "), Buffer.from("world")), { maxBytes: 100 });
    expect(r).toMatchObject({ bytes: 11, sha256: "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9" });
    const all = await store.open("u1/abc");
    expect(all.size).toBe(11);
    const part = await store.open("u1/abc", { start: 6, end: 10 });
    expect((await part.stream.toArray()).toString()).toBe("world");
    await store.delete("u1/abc");
    await expect(store.open("u1/abc")).rejects.toMatchObject({ code: "not_found" });
  });
  it("rejects keys that try to leave the root", async () => {
    const store = createLocalFileStore(mkdtempSync(join(tmpdir(), "fs-")));
    for (const key of ["../etc/passwd", "u1/../../x", "/abs/path", "u1/a/b", "u1\\x", "", "u1/", "u1/a.b"]) {
      await expect(store.open(key), key).rejects.toBeInstanceOf(FileStoreError);
      await expect(store.delete(key), key).rejects.toBeInstanceOf(FileStoreError);
    }
  });
  it("leaves nothing behind when a file is too large, wrong, or empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fs-"));
    const store = createLocalFileStore(dir);
    await expect(store.put("u1/big", src(Buffer.alloc(50), Buffer.alloc(60)), { maxBytes: 100 })).rejects.toMatchObject({ code: "too_large" });
    await expect(store.put("u1/bad", src(Buffer.from("nope")), { maxBytes: 100, acceptHead: () => false })).rejects.toMatchObject({ code: "bad_type" });
    await expect(store.put("u1/empty", src(), { maxBytes: 100 })).rejects.toMatchObject({ code: "bad_type" });
    expect(readdirSync(join(dir, "u1"))).toEqual([]);
  });
});

describe("uploads", () => {
  it("stores a PDF as a private document and serves it back to its owner", async () => {
    const { alice, bob, anon, db, dir } = await setup();
    const up = await uploadPdf(alice, "my_great_paper.pdf");
    const doc = (await alice.get(`/api/documents/${up.documentId}`)).json().document;
    expect(doc).toMatchObject({ title: "my great paper", source: "Upload", sourceType: "manual" });
    expect((await bob.get(`/api/documents/${up.documentId}`)).statusCode).toBe(404);
    expect((await alice.get(`/api/search?q=great+paper&mode=bm25`)).json().results).toHaveLength(1);
    expect((await bob.get(`/api/search?q=great+paper&mode=bm25`)).json().results).toEqual([]);

    const file = await alice.get(`/api/files/${up.fileId}`);
    expect(file.statusCode).toBe(200);
    expect(file.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(file.headers).toMatchObject({ "content-type": "application/pdf", "x-content-type-options": "nosniff", "accept-ranges": "bytes" });
    expect(file.headers["content-security-policy"]).toContain("sandbox");
    expect(file.headers["cache-control"]).toMatch(/^private/);
    expect((await bob.get(`/api/files/${up.fileId}`)).statusCode).toBe(404);
    expect((await anon.get(`/api/files/${up.fileId}`)).statusCode).toBe(401);
    const row = db.prepare("SELECT storage_key, sha256 FROM files WHERE id = ?").get(up.fileId) as { storage_key: string; sha256: string };
    expect(row.storage_key).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
    expect(existsSync(join(dir, row.storage_key))).toBe(true);
  });

  it("uses the title field, and sanitises filenames", async () => {
    const { alice } = await setup();
    const a = await uploadPdf(alice, "x.pdf", PDF("a"), { title: "  Attention paper  " });
    expect((await alice.get(`/api/documents/${a.documentId}`)).json().document.title).toBe("Attention paper");
    const b = await uploadPdf(alice, "../../etc/passwd\u0001.pdf", PDF("b"));
    const title = (await alice.get(`/api/documents/${b.documentId}`)).json().document.title as string;
    expect(title).toBe("passwd");
  });

  it("serves byte ranges and refuses bad ones", async () => {
    const { alice } = await setup();
    const body = PDF("x".repeat(500));
    const up = await uploadPdf(alice, "r.pdf", body);
    const r = await alice.get(`/api/files/${up.fileId}`, { range: "bytes=0-7" });
    expect(r.statusCode).toBe(206);
    expect(r.rawPayload.toString()).toBe("%PDF-1.7");
    expect(r.headers["content-range"]).toBe(`bytes 0-7/${body.length}`);
    const tail = await alice.get(`/api/files/${up.fileId}`, { range: "bytes=-6" });
    expect(tail.rawPayload.toString()).toBe("%%EOF\n");
    const bad = await alice.get(`/api/files/${up.fileId}`, { range: `bytes=${body.length + 5}-` });
    expect(bad.statusCode).toBe(416);
    expect(bad.headers["content-range"]).toBe(`bytes */${body.length}`);
  });

  it("refuses non-PDFs even when they claim to be PDFs", async () => {
    const { alice, db, dir } = await setup();
    for (const content of [Buffer.from("<html><script>alert(1)</script></html>"), Buffer.from("MZ\x90\x00 pretend exe"), Buffer.from("PK\x03\x04 zip")]) {
      const res = await alice.upload(form({}, { name: "evil.pdf", content, type: "application/pdf" }));
      expect(res.statusCode).toBe(415);
    }
    expect((await alice.upload(form({}, { name: "empty.pdf", content: Buffer.alloc(0) }))).statusCode).toBe(415);
    expect((db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n).toBe(0);
    expect((db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n).toBe(0);
    const left = existsSync(join(dir)) ? readdirSync(dir).flatMap((u) => readdirSync(join(dir, u))) : [];
    expect(left).toEqual([]);
  });

  it("enforces the per-file size limit and leaves nothing behind", async () => {
    const { alice, db, dir } = await setup({ MAX_FILE_BYTES: 1000 });
    const res = await alice.upload(form({}, { name: "big.pdf", content: PDF("x".repeat(5000)) }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toMatchObject({ error: "file_too_large", maxBytes: 1000 });
    expect((db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n).toBe(0);
    expect(readdirSync(dir).flatMap((u) => readdirSync(join(dir, u)))).toEqual([]);
  });

  it("enforces the per-user storage quota", async () => {
    const { alice, bob, db, dir } = await setup({ USER_FILE_QUOTA_BYTES: 600 });
    await uploadPdf(alice, "a.pdf", PDF("a".repeat(300)));
    const over = await alice.upload(form({}, { name: "b.pdf", content: PDF("b".repeat(400)) }));
    expect(over.statusCode).toBe(413);
    expect(over.json().error).toBe("quota_exceeded");
    expect((db.prepare("SELECT COUNT(*) AS n FROM files").get() as { n: number }).n).toBe(1);
    // Another user has their own quota.
    await uploadPdf(bob, "c.pdf", PDF("c".repeat(300)));
    const used = (await alice.get("/api/me/usage")).json();
    expect(used).toMatchObject({ fileQuotaBytes: 600, documents: 1 });
    expect(used.fileBytes).toBeGreaterThan(300);
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it("rejects the same file twice for one user, but not across users", async () => {
    const { alice, bob } = await setup();
    const first = await uploadPdf(alice, "p.pdf", PDF("same"));
    const again = await alice.upload(form({}, { name: "p2.pdf", content: PDF("same") }));
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: "duplicate_file", documentId: first.documentId });
    const other = await bob.upload(form({}, { name: "p.pdf", content: PDF("same") }));
    expect(other.statusCode).toBe(201);
  });

  it("needs a session and a file", async () => {
    const { alice, anon } = await setup();
    expect((await anon.upload(form({}, { name: "a.pdf", content: PDF() }))).statusCode).toBe(401);
    expect((await alice.upload(form({ title: "no file" }))).statusCode).toBe(400);
  });

  it("attaches a PDF to one of your own link-only documents, once", async () => {
    const { alice, bob, db } = await setup();
    const uid = (db.prepare("SELECT id FROM users WHERE email='alice@example.com'").get() as { id: string }).id;
    db.prepare("INSERT INTO documents (id, owner_id, title, url, source, source_type, content, metadata) VALUES ('d1', ?, 'Saved link', 'https://j.example/a', 'j', 'manual', 'Saved link', '{\"linkOnly\":true}')").run(uid);
    expect((await bob.upload(form({}, { name: "a.pdf", content: PDF("1") }), "/api/documents/d1/file")).statusCode).toBe(404);
    const ok = await alice.upload(form({}, { name: "a.pdf", content: PDF("1") }), "/api/documents/d1/file");
    expect(ok.statusCode).toBe(201);
    expect(ok.json().documentId).toBe("d1");
    expect((await alice.upload(form({}, { name: "b.pdf", content: PDF("2") }), "/api/documents/d1/file")).statusCode).toBe(409);
    const reader = (await alice.get("/api/documents/d1/reader")).json().reader;
    expect(reader).toMatchObject({ mode: "pdf", fileUrl: `/api/files/${ok.json().fileId}` });
  });

  it("deleting a file keeps the document; deleting the document removes the file from disk", async () => {
    const { alice, db, dir } = await setup();
    const a = await uploadPdf(alice, "a.pdf", PDF("a"));
    const keyA = (db.prepare("SELECT storage_key FROM files WHERE id = ?").get(a.fileId) as { storage_key: string }).storage_key;
    expect((await alice.del(`/api/files/${a.fileId}`)).statusCode).toBe(204);
    expect(existsSync(join(dir, keyA))).toBe(false);
    expect((await alice.get(`/api/documents/${a.documentId}`)).statusCode).toBe(200);

    const b = await uploadPdf(alice, "b.pdf", PDF("b"));
    const keyB = (db.prepare("SELECT storage_key FROM files WHERE id = ?").get(b.fileId) as { storage_key: string }).storage_key;
    expect((await alice.del(`/api/documents/${b.documentId}`)).statusCode).toBe(204);
    expect(existsSync(join(dir, keyB))).toBe(false);
    expect((db.prepare("SELECT COUNT(*) AS n FROM files WHERE id = ?").get(b.fileId) as { n: number }).n).toBe(0);
  });

  it("deleting the account removes every file from disk", async () => {
    const { alice, bob, dir } = await setup();
    await uploadPdf(alice, "a.pdf", PDF("a"));
    await uploadPdf(alice, "b.pdf", PDF("b"));
    await uploadPdf(bob, "c.pdf", PDF("c"));
    expect((await alice.del("/api/me")).statusCode).toBe(204);
    const remaining = readdirSync(dir).flatMap((u) => readdirSync(join(dir, u)));
    expect(remaining).toHaveLength(1);
  });
});

describe("library and progress", () => {
  it("opening a document records progress and creates the item", async () => {
    const { alice } = await setup();
    const { documentId } = await uploadPdf(alice);
    expect((await alice.get(`/api/library/${documentId}`)).statusCode).toBe(404);
    const res = await alice.post(`/api/library/${documentId}/progress`, { eventId: "evt-0001", pageCount: 4, pagesRead: [1, 2], position: { page: 2, offset: 0.4 }, secondsDelta: 15 });
    expect(res.statusCode).toBe(200);
    expect(res.json().item).toMatchObject({ status: "reading", percent: 50, pagesRead: 2, pageCount: 4, secondsRead: 15, lastPosition: { page: 2, offset: 0.4 }, hasFile: true });
  });

  it("retries are safe: pages merge, time counts once per eventId", async () => {
    const { alice, db } = await setup();
    const { documentId } = await uploadPdf(alice);
    const ev = { eventId: "evt-retry-1", pageCount: 10, pagesRead: [1, 2], secondsDelta: 15 };
    await alice.post(`/api/library/${documentId}/progress`, ev);
    const again = await alice.post(`/api/library/${documentId}/progress`, ev);
    expect(again.json().item).toMatchObject({ secondsRead: 15, pagesRead: 2 });
    const next = await alice.post(`/api/library/${documentId}/progress`, { eventId: "evt-retry-2", pagesRead: [3], secondsDelta: 10 });
    expect(next.json().item).toMatchObject({ secondsRead: 25, pagesRead: 3, percent: 30 });
    const day = db.prepare("SELECT seconds_read FROM reading_days").get() as { seconds_read: number };
    expect(day.seconds_read).toBe(25);
  });

  it("the position may move backward, percent may not; finishing at 90", async () => {
    const { alice } = await setup();
    const { documentId } = await uploadPdf(alice);
    await alice.post(`/api/library/${documentId}/progress`, { pageCount: 10, pagesRead: [1, 2, 3, 4, 5, 6], position: { page: 6, offset: 0 } });
    const back = await alice.post(`/api/library/${documentId}/progress`, { position: { page: 1, offset: 0 } });
    expect(back.json().item).toMatchObject({ percent: 60, lastPosition: { page: 1, offset: 0 } });
    const done = await alice.post(`/api/library/${documentId}/progress`, { pagesRead: [7, 8, 9] });
    expect(done.json().item).toMatchObject({ status: "finished", percent: 90 });
    expect(done.json().item.finishedAt).toBeTruthy();
  });

  it("a manual status sticks, and reset clears progress but keeps time", async () => {
    const { alice } = await setup();
    const { documentId } = await uploadPdf(alice);
    await alice.post(`/api/library/${documentId}/progress`, { pageCount: 2, pagesRead: [1], secondsDelta: 20 });
    const manual = await alice.patch(`/api/library/${documentId}`, { status: "unread" });
    expect(manual.json().item).toMatchObject({ status: "unread", statusManual: true, startedAt: null });
    const after = await alice.post(`/api/library/${documentId}/progress`, { pagesRead: [2] });
    expect(after.json().item).toMatchObject({ status: "unread", percent: 100 });
    const reset = await alice.post(`/api/library/${documentId}/reset`);
    expect(reset.json().item).toMatchObject({ status: "unread", statusManual: false, percent: 0, pagesRead: 0, lastPosition: null, secondsRead: 20 });
    const fin = await alice.patch(`/api/library/${documentId}`, { status: "finished" });
    expect(fin.json().item).toMatchObject({ status: "finished", finishedAt: expect.any(String) });
  });

  it("link-only items have no percent and a manual status only", async () => {
    const { alice, db } = await setup();
    const uid = (db.prepare("SELECT id FROM users WHERE email='alice@example.com'").get() as { id: string }).id;
    db.prepare("INSERT INTO documents (id, owner_id, title, url, source, source_type, content, metadata) VALUES ('l1', ?, 'Link', 'https://j.example/x', 'j', 'manual', 'Link', '{\"linkOnly\":true}')").run(uid);
    const added = await alice.put("/api/library/l1");
    expect(added.statusCode).toBe(201);
    expect(added.json().item.percent).toBeNull();
    const p = await alice.post("/api/library/l1/progress", { pageCount: 3, pagesRead: [1, 2, 3], secondsDelta: 5 });
    expect(p.json().item).toMatchObject({ percent: null, status: "unread", secondsRead: 5 });
    expect((await alice.patch("/api/library/l1", { status: "finished" })).json().item.status).toBe("finished");
  });

  it("save, list, filter, sort and remove", async () => {
    const { alice } = await setup();
    const a = await uploadPdf(alice, "alpha.pdf", PDF("a"));
    const b = await uploadPdf(alice, "bravo.pdf", PDF("b"));
    expect((await alice.put(`/api/library/${a.documentId}`)).statusCode).toBe(201);
    expect((await alice.put(`/api/library/${a.documentId}`)).statusCode).toBe(200);
    await alice.put(`/api/library/${b.documentId}`);
    await alice.post(`/api/library/${b.documentId}/progress`, { pageCount: 2, pagesRead: [1] });
    expect((await alice.get("/api/library")).json().items).toHaveLength(2);
    expect((await alice.get("/api/library?status=reading")).json().items.map((i: { title: string }) => i.title)).toEqual(["bravo"]);
    expect((await alice.get("/api/library?sort=title")).json().items.map((i: { title: string }) => i.title)).toEqual(["alpha", "bravo"]);
    expect((await alice.get("/api/library")).json().items[0].title).toBe("bravo");
    expect((await alice.del(`/api/library/${a.documentId}`)).statusCode).toBe(204);
    expect((await alice.get(`/api/documents/${a.documentId}`)).statusCode).toBe(200);
    expect((await alice.del(`/api/library/${a.documentId}`)).statusCode).toBe(404);
  });

  it("is private to each user and respects document visibility", async () => {
    const { alice, bob, admin, anon } = await setup();
    const mine = await uploadPdf(alice, "private.pdf", PDF("p"));
    expect((await bob.put(`/api/library/${mine.documentId}`)).statusCode).toBe(404);
    expect((await bob.post(`/api/library/${mine.documentId}/progress`, { pagesRead: [1] })).statusCode).toBe(404);
    await alice.put(`/api/library/${mine.documentId}`);
    expect((await bob.get(`/api/library/${mine.documentId}`)).statusCode).toBe(404);
    expect((await bob.get("/api/library")).json().items).toEqual([]);
    expect((await bob.patch(`/api/library/${mine.documentId}`, { status: "finished" })).statusCode).toBe(404);
    expect((await anon.get("/api/library")).statusCode).toBe(401);
    // Public documents can be saved and read by anyone.
    await admin.post("/api/ingest", { mode: "seed" });
    const pub = (await bob.get("/api/documents?limit=1")).json().documents[0].id as string;
    expect((await bob.put(`/api/library/${pub}`)).statusCode).toBe(201);
    expect((await alice.get(`/api/library/${pub}`)).statusCode).toBe(404);
  });

  it("validates progress events", async () => {
    const { alice } = await setup();
    const { documentId } = await uploadPdf(alice);
    for (const bad of [{ secondsDelta: 31 }, { secondsDelta: -1 }, { pagesRead: [0] }, { pageCount: 0 }, { position: { page: 0 } }, { position: { scroll: 2 } }, { status: "finished" }, { eventId: "x" }]) {
      expect((await alice.post(`/api/library/${documentId}/progress`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    expect((await alice.patch(`/api/library/${documentId}`, { status: "done" })).statusCode).toBe(400);
  });

  it("removing a document removes its library item; the reader reports the resume position", async () => {
    const { alice, anon } = await setup();
    const { documentId } = await uploadPdf(alice);
    await alice.post(`/api/library/${documentId}/progress`, { pageCount: 9, pagesRead: [1], position: { page: 3, offset: 0.25 } });
    expect((await alice.get(`/api/documents/${documentId}/reader`)).json().reader).toMatchObject({ mode: "pdf", lastPosition: { page: 3, offset: 0.25 } });
    expect((await anon.get(`/api/documents/${documentId}/reader`)).statusCode).toBe(404);
    await alice.del(`/api/documents/${documentId}`);
    expect((await alice.get("/api/library")).json().items).toEqual([]);
  });

  it("anyone can open a public paper; anonymous readers get no position", async () => {
    const { admin, anon, db } = await setup();
    db.prepare("INSERT INTO documents (id, title, url, source, source_type, content, metadata) VALUES ('pub1', 'Attention', 'https://arxiv.org/abs/1706.03762', 'arXiv', 'arxiv', 'abstract text', '{}')").run();
    void admin;
    const r = (await anon.get("/api/documents/pub1/reader")).json().reader;
    expect(r).toMatchObject({ mode: "pdf", pdfUrl: "https://arxiv.org/pdf/1706.03762", lastPosition: null });
  });

  it("is removed with the account", async () => {
    const { alice, db } = await setup();
    const { documentId } = await uploadPdf(alice);
    await alice.post(`/api/library/${documentId}/progress`, { pagesRead: [1], secondsDelta: 5, eventId: "evt-delete-1" });
    await alice.del("/api/me");
    for (const t of ["library_items", "reading_days", "progress_events", "files"]) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, t).toBe(0);
    }
  });
});
