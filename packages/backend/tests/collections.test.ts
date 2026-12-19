import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { indexDocument } from "../src/retrieval/indexer.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";

async function setup() {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig();
  const app = buildApp({
    db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "col-"))),
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const uid = (e: string) => (db.prepare("SELECT id FROM users WHERE email = ?").get(e) as { id: string }).id;
  const as = (email?: string) => {
    const headers = email ? { cookie: signInCookie(db, email) } : {};
    return {
      get: (url: string) => app.inject({ method: "GET", url, headers }),
      post: (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers }),
      put: (url: string, payload?: object) => app.inject({ method: "PUT", url, payload, headers }),
      patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, payload, headers }),
      del: (url: string) => app.inject({ method: "DELETE", url, headers }),
    };
  };
  const alice = as("alice@example.com");
  const bob = as("bob@example.com");
  const anon = as();
  const A = uid("alice@example.com");
  const B = uid("bob@example.com");
  const doc = async (owner: string | null, title: string) =>
    (await indexDocument(db, embedder, { title, url: null, source: "t", sourceType: "manual", summary: null, content: title, tags: [], metadata: {}, publishedAt: null }, owner)).documentId;
  return { db, alice, bob, anon, A, B, doc };
}
type C = Awaited<ReturnType<typeof setup>>["alice"];
const make = async (c: C, name: string, description?: string) => {
  const r = await c.post("/api/collections", { name, ...(description !== undefined ? { description } : {}) });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: string; name: string; description: string; count: number; finished: number };
};
const titles = async (c: C, id: string) => ((await c.get(`/api/collections/${id}`)).json().items as Array<{ title: string }>).map((i) => i.title);

describe("collections", () => {
  it("creates, lists, renames and deletes", async () => {
    const { alice } = await setup();
    const c = await make(alice, "  Thesis reading  ", "chapter 2");
    expect(c).toMatchObject({ name: "Thesis reading", description: "chapter 2", count: 0, finished: 0 });
    await make(alice, "alpha");
    expect((await alice.get("/api/collections")).json().collections.map((x: { name: string }) => x.name)).toEqual(["alpha", "Thesis reading"]);
    const p = await alice.patch(`/api/collections/${c.id}`, { name: "Thesis", description: "" });
    expect(p.json()).toMatchObject({ name: "Thesis", description: "" });
    expect((await alice.patch(`/api/collections/${c.id}`, { description: "kept name" })).json().name).toBe("Thesis");
    expect((await alice.del(`/api/collections/${c.id}`)).statusCode).toBe(204);
    expect((await alice.get(`/api/collections/${c.id}`)).statusCode).toBe(404);
    expect((await alice.del(`/api/collections/${c.id}`)).statusCode).toBe(404);
  });

  it("validates input and refuses duplicate names in any case", async () => {
    const { alice } = await setup();
    const c = await make(alice, "Reading");
    for (const body of [{}, { name: "" }, { name: "   " }, { name: "x".repeat(81) }, { name: "ok", description: "y".repeat(501) }, { name: "ok", extra: 1 }, { name: 4 }]) {
      expect((await alice.post("/api/collections", body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await alice.post("/api/collections", { name: "reading" })).statusCode).toBe(409);
    const other = await make(alice, "Other");
    expect((await alice.patch(`/api/collections/${other.id}`, { name: "READING" })).statusCode).toBe(409);
    expect((await alice.patch(`/api/collections/${c.id}`, { name: "Reading" })).statusCode).toBe(200);
    expect((await alice.patch(`/api/collections/${c.id}`, {})).statusCode).toBe(400);
    expect((await alice.patch(`/api/collections/${c.id}`, { name: "" })).statusCode).toBe(400);
  });

  it("adds papers at the end, once, and removes them without leaving gaps", async () => {
    const { alice, A, doc } = await setup();
    const [a, b, c] = [await doc(A, "A"), await doc(null, "B"), await doc(A, "C")];
    const col = await make(alice, "List");
    for (const d of [a, b, c]) expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: d })).statusCode).toBe(201);
    expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: a })).statusCode).toBe(200);
    expect(await titles(alice, col.id)).toEqual(["A", "B", "C"]);
    expect((await alice.del(`/api/collections/${col.id}/items/${b}`)).statusCode).toBe(204);
    const items = (await alice.get(`/api/collections/${col.id}`)).json().items as Array<{ title: string; position: number }>;
    expect(items.map((i) => [i.title, i.position])).toEqual([["A", 0], ["C", 1]]);
    expect((await alice.del(`/api/collections/${col.id}/items/${b}`)).statusCode).toBe(404);
    expect((await alice.get("/api/collections")).json().collections[0].count).toBe(2);
  });

  it("reorders, and insists on the exact set of items", async () => {
    const { alice, A, doc } = await setup();
    const [a, b, c] = [await doc(A, "A"), await doc(A, "B"), await doc(A, "C")];
    const col = await make(alice, "List");
    for (const d of [a, b, c]) await alice.post(`/api/collections/${col.id}/items`, { documentId: d });
    const r = await alice.put(`/api/collections/${col.id}/order`, { documentIds: [c, a, b] });
    expect(r.json().items.map((i: { title: string }) => i.title)).toEqual(["C", "A", "B"]);
    expect(await titles(alice, col.id)).toEqual(["C", "A", "B"]);
    for (const ids of [[a, b], [a, b, c, c], [a, b, "other"], [a, a, b], []]) {
      expect((await alice.put(`/api/collections/${col.id}/order`, { documentIds: ids })).statusCode, JSON.stringify(ids)).toBe(400);
    }
    expect(await titles(alice, col.id)).toEqual(["C", "A", "B"]);
    expect((await alice.put(`/api/collections/${col.id}/order`, { ids: [] })).statusCode).toBe(400);
  });

  it("shows your reading status for each paper and a finished count", async () => {
    const { alice, A, doc } = await setup();
    const [a, b, c] = [await doc(A, "A"), await doc(A, "B"), await doc(A, "C")];
    const col = await make(alice, "List");
    for (const d of [a, b, c]) await alice.post(`/api/collections/${col.id}/items`, { documentId: d });
    await alice.post(`/api/library/${a}/progress`, { pageCount: 1, pagesRead: [1] });
    await alice.post(`/api/library/${b}/progress`, { pageCount: 4, pagesRead: [1] });
    const got = (await alice.get(`/api/collections/${col.id}`)).json();
    expect(got.items.map((i: { status: string | null; percent: number | null }) => [i.status, i.percent])).toEqual([["finished", 100], ["reading", 25], [null, null]]);
    expect(got).toMatchObject({ count: 3, finished: 1 });
    expect((await alice.get("/api/collections")).json().collections[0]).toMatchObject({ count: 3, finished: 1 });
  });

  it("only takes papers you can see", async () => {
    const { alice, B, doc } = await setup();
    const bobs = await doc(B, "Bobs private");
    const col = await make(alice, "List");
    expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: bobs })).statusCode).toBe(404);
    expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: "nope" })).statusCode).toBe(404);
    expect((await alice.post(`/api/collections/${col.id}/items`, {})).statusCode).toBe(400);
    expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: "x", more: 1 })).statusCode).toBe(400);
  });

  it("is private to its owner in every route", async () => {
    const { alice, bob, anon, A, doc } = await setup();
    const d = await doc(null, "Public");
    const col = await make(alice, "Mine");
    await alice.post(`/api/collections/${col.id}/items`, { documentId: d });
    expect((await bob.get("/api/collections")).json().collections).toEqual([]);
    expect((await bob.get(`/api/collections/${col.id}`)).statusCode).toBe(404);
    expect((await bob.patch(`/api/collections/${col.id}`, { name: "x" })).statusCode).toBe(404);
    expect((await bob.del(`/api/collections/${col.id}`)).statusCode).toBe(404);
    expect((await bob.post(`/api/collections/${col.id}/items`, { documentId: d })).statusCode).toBe(404);
    expect((await bob.del(`/api/collections/${col.id}/items/${d}`)).statusCode).toBe(404);
    expect((await bob.put(`/api/collections/${col.id}/order`, { documentIds: [d] })).statusCode).toBe(404);
    expect((await bob.get(`/api/documents/${d}/collections`)).json().collections).toEqual([]);
    // Same name is fine for another person.
    expect((await bob.post("/api/collections", { name: "Mine" })).statusCode).toBe(201);
    for (const r of [await anon.get("/api/collections"), await anon.post("/api/collections", { name: "x" }), await anon.get(`/api/collections/${col.id}`)]) expect(r.statusCode).toBe(401);
    expect(await titles(alice, col.id)).toEqual(["Public"]);
    void A;
  });

  it("keeps papers when a collection is deleted, and drops them from collections when a paper is deleted", async () => {
    const { alice, A, doc } = await setup();
    const [a, b] = [await doc(A, "A"), await doc(A, "B")];
    const col = await make(alice, "List");
    for (const d of [a, b]) await alice.post(`/api/collections/${col.id}/items`, { documentId: d });
    await alice.del(`/api/documents/${a}`);
    expect(await titles(alice, col.id)).toEqual(["B"]);
    await alice.del(`/api/collections/${col.id}`);
    expect((await alice.get(`/api/documents/${b}`)).statusCode).toBe(200);
  });

  it("lists the collections a paper is in and filters the library by collection", async () => {
    const { alice, A, doc } = await setup();
    const [a, b] = [await doc(A, "A"), await doc(A, "B")];
    for (const d of [a, b]) await alice.put(`/api/library/${d}`);
    const one = await make(alice, "One");
    const two = await make(alice, "Two");
    await alice.post(`/api/collections/${one.id}/items`, { documentId: a });
    await alice.post(`/api/collections/${two.id}/items`, { documentId: a });
    await alice.post(`/api/collections/${two.id}/items`, { documentId: b });
    expect((await alice.get(`/api/documents/${a}/collections`)).json().collections.map((c: { name: string }) => c.name)).toEqual(["One", "Two"]);
    expect((await alice.get(`/api/library?collection=${one.id}`)).json().items.map((i: { title: string }) => i.title)).toEqual(["A"]);
    expect((await alice.get(`/api/library?collection=${two.id}`)).json().items).toHaveLength(2);
    expect((await alice.get("/api/library?collection=missing")).json().items).toEqual([]);
    expect((await alice.get("/api/documents/nope/collections")).statusCode).toBe(404);
  });

  it("enforces size limits", async () => {
    const { alice, A, doc, db } = await setup();
    const col = await make(alice, "Big");
    const d = await doc(A, "A");
    const insert = db.prepare("INSERT INTO collection_items (collection_id, document_id, position) VALUES (?, ?, ?)");
    const filler = db.prepare("INSERT INTO documents (id, owner_id, title, source, source_type, content) VALUES (?, ?, 'f', 's', 'manual', 'c')");
    for (let i = 0; i < 500; i++) { filler.run(`f${i}`, A); insert.run(col.id, `f${i}`, i); }
    expect((await alice.post(`/api/collections/${col.id}/items`, { documentId: d })).statusCode).toBe(429);
    const ins = db.prepare("INSERT INTO collections (id, user_id, name) VALUES (?, ?, ?)");
    for (let i = 0; i < 99; i++) ins.run(`c${i}`, A, `n${i}`);
    expect((await alice.post("/api/collections", { name: "one more" })).statusCode).toBe(429);
  });

  it("goes with the account and appears in the export", async () => {
    const { alice, A, doc, db } = await setup();
    const d = await doc(A, "A");
    const col = await make(alice, "Exported list");
    await alice.post(`/api/collections/${col.id}/items`, { documentId: d });
    expect(JSON.stringify((await alice.get("/api/me/export")).json())).toContain("Exported list");
    expect((await alice.del("/api/me")).statusCode).toBe(204);
    for (const t of ["collections", "collection_items"]) expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, t).toBe(0);
  });
});
