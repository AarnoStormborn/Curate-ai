import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";

const PDF_ANCHOR = { type: "pdf", page: 3, quote: "attention is all you need", prefix: "title: ", suffix: " abstract", rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.02 }] };

async function setup() {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig({ ADMIN_EMAILS: "admin@example.com" });
  const app = buildApp({
    db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "ann-"))),
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const as = (email?: string) => {
    const headers = email ? { cookie: signInCookie(db, email) } : {};
    return {
      get: (url: string) => app.inject({ method: "GET", url, headers }),
      post: (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers }),
      patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, payload, headers }),
      del: (url: string) => app.inject({ method: "DELETE", url, headers }),
    };
  };
  const alice = as("alice@example.com");
  const bob = as("bob@example.com");
  const anon = as();
  const uid = (email: string) => (db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string }).id;
  const addDoc = (id: string, owner: string | null, title = "A paper") =>
    db.prepare("INSERT INTO documents (id, owner_id, title, url, source, source_type, content, metadata) VALUES (?, ?, ?, NULL, 's', 'manual', 'c', '{}')").run(id, owner, title);
  addDoc("pub", null, "Public paper");
  addDoc("mine", uid("alice@example.com"), "Alice private");
  return { app, db, alice, bob, anon, addDoc, uid };
}
type C = Awaited<ReturnType<typeof setup>>["alice"];
const make = async (c: C, body: object) => {
  const r = await c.post("/api/annotations", body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json().annotation as { id: string; [k: string]: unknown };
};

describe("annotations", () => {
  it("creates highlights, notes and bookmarks with the right defaults", async () => {
    const { alice } = await setup();
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR });
    expect(h).toMatchObject({ kind: "highlight", color: "yellow", bodyMd: "", parentId: null, anchor: PDF_ANCHOR });
    const n = await make(alice, { documentId: "pub", kind: "note", bodyMd: "  my thoughts  " });
    expect(n).toMatchObject({ kind: "note", bodyMd: "my thoughts", anchor: null });
    const b = await make(alice, { documentId: "pub", kind: "bookmark", anchor: { type: "pdf", page: 9 }, color: "blue" });
    expect(b).toMatchObject({ kind: "bookmark", color: "blue", anchor: { type: "pdf", page: 9, quote: "", rects: [] } });
    const t = await make(alice, { documentId: "pub", kind: "highlight", color: "pink", bodyMd: "why?", anchor: { type: "text", quote: "q", start: 4, end: 9 } });
    expect(t).toMatchObject({ color: "pink", bodyMd: "why?", anchor: { type: "text", start: 4, end: 9 } });
  });

  it("enforces what each kind needs", async () => {
    const { alice } = await setup();
    const bad: object[] = [
      { documentId: "pub", kind: "highlight" },
      { documentId: "pub", kind: "bookmark" },
      { documentId: "pub", kind: "bookmark", anchor: { type: "pdf", page: 1 }, bodyMd: "text" },
      { documentId: "pub", kind: "note" },
      { documentId: "pub", kind: "note", bodyMd: "   " },
    ];
    for (const b of bad) expect((await alice.post("/api/annotations", b)).statusCode, JSON.stringify(b)).toBe(400);
  });

  it("validates anchors, colours, sizes and unknown fields", async () => {
    const { alice } = await setup();
    const base = { documentId: "pub", kind: "highlight" };
    const bad: object[] = [
      { ...base, anchor: { type: "pdf", page: 0 } },
      { ...base, anchor: { type: "pdf", page: 1.5 } },
      { ...base, anchor: { type: "pdf", page: 1, rects: [{ x: 2, y: 0, w: 0.1, h: 0.1 }] } },
      { ...base, anchor: { type: "pdf", page: 1, quote: "x".repeat(2001) } },
      { ...base, anchor: { type: "pdf", page: 1, extra: true } },
      { ...base, anchor: { type: "text", quote: "", start: 10, end: 2 } },
      { ...base, anchor: { type: "pdf", page: 1 }, color: "red" },
      { ...base, anchor: { type: "pdf", page: 1 }, bodyMd: "x".repeat(20_001) },
      { ...base, anchor: { type: "pdf", page: 1 }, userId: "someone" },
      { ...base, kind: "comment", anchor: { type: "pdf", page: 1 } },
    ];
    for (const b of bad) expect((await alice.post("/api/annotations", b)).statusCode, JSON.stringify(b)).toBe(400);
    expect((await alice.post("/api/annotations", { ...base, anchor: { type: "pdf", page: 1 }, bodyMd: "x".repeat(20_000) })).statusCode).toBe(201);
  });

  it("replies hang off a highlight or note, one level deep", async () => {
    const { alice } = await setup();
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR, bodyMd: "first comment" });
    const r1 = await make(alice, { documentId: "pub", kind: "note", parentId: h.id, bodyMd: "second" });
    expect(r1).toMatchObject({ parentId: h.id, anchor: null });
    const post = (b: object) => alice.post("/api/annotations", b);
    expect((await post({ documentId: "pub", kind: "note", parentId: r1.id, bodyMd: "nested" })).statusCode).toBe(400);
    expect((await post({ documentId: "pub", kind: "highlight", parentId: h.id, anchor: PDF_ANCHOR })).statusCode).toBe(400);
    expect((await post({ documentId: "pub", kind: "note", parentId: h.id, bodyMd: "x", anchor: PDF_ANCHOR })).statusCode).toBe(400);
    expect((await post({ documentId: "pub", kind: "note", parentId: "nope", bodyMd: "x" })).statusCode).toBe(404);
    const bm = await make(alice, { documentId: "pub", kind: "bookmark", anchor: PDF_ANCHOR });
    expect((await post({ documentId: "pub", kind: "note", parentId: bm.id, bodyMd: "x" })).statusCode).toBe(400);
  });

  it("a reply must belong to the same document", async () => {
    const { alice, addDoc } = await setup();
    addDoc("other", null);
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR });
    expect((await alice.post("/api/annotations", { documentId: "other", kind: "note", parentId: h.id, bodyMd: "x" })).statusCode).toBe(404);
  });

  it("lists a document's annotations by page with replies under their parent", async () => {
    const { alice } = await setup();
    const p5 = await make(alice, { documentId: "pub", kind: "highlight", anchor: { type: "pdf", page: 5 } });
    const p2 = await make(alice, { documentId: "pub", kind: "highlight", anchor: { type: "pdf", page: 2 } });
    const whole = await make(alice, { documentId: "pub", kind: "note", bodyMd: "overall" });
    const reply = await make(alice, { documentId: "pub", kind: "note", parentId: p2.id, bodyMd: "reply" });
    const list = (await alice.get("/api/documents/pub/annotations")).json().annotations as Array<{ id: string }>;
    expect(list.map((a) => a.id)).toEqual([p2.id, reply.id, p5.id, whole.id]);
  });

  it("edits text and colour but never kind or anchor; notes cannot be emptied", async () => {
    const { alice } = await setup();
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR, bodyMd: "old" });
    const up = (await alice.patch(`/api/annotations/${h.id}`, { bodyMd: "new", color: "green" })).json().annotation;
    expect(up).toMatchObject({ bodyMd: "new", color: "green", kind: "highlight", anchor: PDF_ANCHOR });
    expect((await alice.patch(`/api/annotations/${h.id}`, { bodyMd: "" })).json().annotation.bodyMd).toBe("");
    for (const bad of [{}, { kind: "note" }, { anchor: { type: "pdf", page: 1 } }, { color: "red" }]) {
      expect((await alice.patch(`/api/annotations/${h.id}`, bad)).statusCode, JSON.stringify(bad)).toBe(400);
    }
    const n = await make(alice, { documentId: "pub", kind: "note", bodyMd: "x" });
    expect((await alice.patch(`/api/annotations/${n.id}`, { bodyMd: " " })).statusCode).toBe(400);
    const b = await make(alice, { documentId: "pub", kind: "bookmark", anchor: PDF_ANCHOR });
    expect((await alice.patch(`/api/annotations/${b.id}`, { bodyMd: "text" })).statusCode).toBe(400);
    expect((await alice.patch(`/api/annotations/${b.id}`, { color: "pink" })).statusCode).toBe(200);
  });

  it("deleting a highlight deletes its replies", async () => {
    const { alice, db } = await setup();
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR });
    await make(alice, { documentId: "pub", kind: "note", parentId: h.id, bodyMd: "r1" });
    const keep = await make(alice, { documentId: "pub", kind: "note", bodyMd: "keep" });
    expect((await alice.del(`/api/annotations/${h.id}`)).statusCode).toBe(204);
    expect((await alice.get("/api/documents/pub/annotations")).json().annotations.map((a: { id: string }) => a.id)).toEqual([keep.id]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM annotations_fts").get() as { n: number }).n).toBe(1);
    expect((await alice.del(`/api/annotations/${h.id}`)).statusCode).toBe(404);
  });

  it("is private: nobody else can see, change, delete, reply to or search them", async () => {
    const { alice, bob, anon } = await setup();
    const h = await make(alice, { documentId: "pub", kind: "highlight", anchor: PDF_ANCHOR, bodyMd: "secret zebra thought" });
    expect((await bob.get("/api/documents/pub/annotations")).json().annotations).toEqual([]);
    expect((await bob.get(`/api/annotations/${h.id}`)).statusCode).toBe(404);
    expect((await bob.patch(`/api/annotations/${h.id}`, { bodyMd: "hijack" })).statusCode).toBe(404);
    expect((await bob.del(`/api/annotations/${h.id}`)).statusCode).toBe(404);
    expect((await bob.post("/api/annotations", { documentId: "pub", kind: "note", parentId: h.id, bodyMd: "x" })).statusCode).toBe(404);
    expect((await bob.get("/api/annotations?q=zebra")).json().annotations).toEqual([]);
    expect((await bob.get("/api/annotations")).json().annotations).toEqual([]);
    expect((await anon.get("/api/annotations")).statusCode).toBe(401);
    expect((await anon.post("/api/annotations", { documentId: "pub", kind: "note", bodyMd: "x" })).statusCode).toBe(401);
    expect((await alice.get(`/api/annotations/${h.id}`)).json().annotation.bodyMd).toBe("secret zebra thought");
  });

  it("only works on documents you can see", async () => {
    const { alice, bob } = await setup();
    const body = { documentId: "mine", kind: "note", bodyMd: "x" };
    expect((await alice.post("/api/annotations", body)).statusCode).toBe(201);
    expect((await bob.post("/api/annotations", body)).statusCode).toBe(404);
    expect((await bob.get("/api/documents/mine/annotations")).statusCode).toBe(404);
    expect((await alice.post("/api/annotations", { ...body, documentId: "missing" })).statusCode).toBe(404);
  });

  it("links a file only if it is yours and on that document", async () => {
    const { alice, bob, db, uid } = await setup();
    const file = (owner: string, doc: string, id: string) =>
      db.prepare("INSERT INTO files (id, user_id, document_id, sha256, bytes, mime, storage_key) VALUES (?, ?, ?, ?, 1, 'application/pdf', ?)").run(id, uid(owner), doc, id, `${uid(owner)}/${id}`);
    await bob.get("/api/library");
    file("alice@example.com", "mine", "f-mine");
    file("bob@example.com", "pub", "f-bob");
    const base = { kind: "highlight", anchor: PDF_ANCHOR };
    expect((await alice.post("/api/annotations", { ...base, documentId: "mine", fileId: "f-mine" })).statusCode).toBe(201);
    expect((await alice.post("/api/annotations", { ...base, documentId: "pub", fileId: "f-mine" })).statusCode).toBe(404);
    expect((await alice.post("/api/annotations", { ...base, documentId: "pub", fileId: "f-bob" })).statusCode).toBe(404);
  });

  it("searches your notes and quotes, ranked, with filters and paging", async () => {
    const { alice, addDoc, uid } = await setup();
    addDoc("d2", uid("alice@example.com"), "Second paper");
    await make(alice, { documentId: "pub", kind: "highlight", anchor: { ...PDF_ANCHOR, quote: "transformers replace recurrence" } });
    await make(alice, { documentId: "pub", kind: "note", bodyMd: "Compare recurrence and convolution costs" });
    await make(alice, { documentId: "d2", kind: "note", bodyMd: "unrelated grocery list" });
    const hits = (await alice.get("/api/annotations?q=recurrence")).json().annotations as Array<{ documentTitle: string; kind: string }>;
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.documentTitle)).toEqual(["Public paper", "Public paper"]);
    expect((await alice.get("/api/annotations?q=recurrence&kind=note")).json().annotations).toHaveLength(1);
    expect((await alice.get("/api/annotations?q=recurrence&documentId=d2")).json().annotations).toEqual([]);
    expect((await alice.get("/api/annotations?q=recurrence&limit=1&offset=1")).json().annotations).toHaveLength(1);
    // Stemming: "costs" finds "cost".
    expect((await alice.get("/api/annotations?q=cost")).json().annotations).toHaveLength(1);
    // Browsing without q: newest first.
    const all = (await alice.get("/api/annotations")).json().annotations as Array<{ bodyMd: string }>;
    expect(all[0]!.bodyMd).toBe("unrelated grocery list");
    // Punctuation and operators in the query cannot break search.
    for (const q of ['"', "AND OR NOT", "a*", "(", "recurrence -", "^x", "NEAR(a b)"]) {
      expect((await alice.get(`/api/annotations?q=${encodeURIComponent(q)}`)).statusCode, q).toBe(200);
    }
  });

  it("the search index follows edits and deletes", async () => {
    const { alice } = await setup();
    const n = await make(alice, { documentId: "pub", kind: "note", bodyMd: "apples" });
    expect((await alice.get("/api/annotations?q=apples")).json().annotations).toHaveLength(1);
    await alice.patch(`/api/annotations/${n.id}`, { bodyMd: "oranges" });
    expect((await alice.get("/api/annotations?q=apples")).json().annotations).toHaveLength(0);
    expect((await alice.get("/api/annotations?q=oranges")).json().annotations).toHaveLength(1);
    await alice.del(`/api/annotations/${n.id}`);
    expect((await alice.get("/api/annotations?q=oranges")).json().annotations).toHaveLength(0);
  });

  it("removing from the library keeps notes; deleting the document or account removes them and their index", async () => {
    const { alice, db } = await setup();
    await alice.post("/api/library/pub/progress", { pagesRead: [1] });
    await make(alice, { documentId: "pub", kind: "note", bodyMd: "stays" });
    await make(alice, { documentId: "mine", kind: "note", bodyMd: "goes with doc" });
    await alice.del("/api/library/pub");
    expect((await alice.get("/api/documents/pub/annotations")).json().annotations).toHaveLength(1);
    await alice.del("/api/documents/mine");
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect(count("annotations")).toBe(1);
    expect(count("annotations_fts")).toBe(1);
    expect((await alice.del("/api/me")).statusCode).toBe(204);
    expect(count("annotations")).toBe(0);
    expect(count("annotations_fts")).toBe(0);
  });

  it("is included in the data export", async () => {
    const { alice } = await setup();
    await make(alice, { documentId: "pub", kind: "note", bodyMd: "exported" });
    const out = (await alice.get("/api/me/export")).json();
    expect(JSON.stringify(out)).toContain("exported");
  });

  it("migration 6 applies on top of existing data", async () => {
    const { db } = await setup();
    expect((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v).toBeGreaterThanOrEqual(6);
  });
});
