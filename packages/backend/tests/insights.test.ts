import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  GraphResponse, NextRecommendation, NoteSearchResponse, RelatedList, SearchResponse, TagSuggestions, Workbench,
} from "@curate-ai/shared";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { indexDocument } from "../src/retrieval/indexer.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";
import { buildWorkbench } from "../src/services/workbench.js";

// Topic vocabularies: the mock embedder is bag-of-words, so shared words mean similar vectors.
const NN = "neural network training gradient descent optimizer loss backpropagation";
const CASTLE = "medieval castle stone fortress siege rampart moat drawbridge";
const COOK = "sourdough bread baking flour yeast oven crust fermentation";

async function setup() {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig();
  const app = buildApp({
    db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "ins-"))),
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const uid = (email: string) => (db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string }).id;
  const as = (email?: string) => {
    const headers = email ? { cookie: signInCookie(db, email) } : {};
    return {
      get: (url: string) => app.inject({ method: "GET", url, headers }),
      post: (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers }),
      put: (url: string) => app.inject({ method: "PUT", url, headers }),
      patch: (url: string, payload: object) => app.inject({ method: "PATCH", url, payload, headers }),
      del: (url: string) => app.inject({ method: "DELETE", url, headers }),
    };
  };
  const alice = as("alice@example.com");
  const bob = as("bob@example.com");
  const anon = as();
  const A = uid("alice@example.com");
  const B = uid("bob@example.com");
  const doc = async (owner: string | null, title: string, content: string, extra: { metadata?: Record<string, unknown>; publishedAt?: string } = {}) =>
    (await indexDocument(db, embedder, { title, url: null, source: "test", sourceType: "manual", summary: null, content, tags: [], metadata: extra.metadata ?? {}, publishedAt: extra.publishedAt ?? null }, owner)).documentId;
  return { db, alice, bob, anon, A, B, doc };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
const save = async (c: Ctx["alice"], ...ids: string[]) => { for (const id of ids) expect((await c.put(`/api/library/${id}`)).statusCode).toBeLessThan(300); };
const names = (r: { json: () => { nodes: Array<{ label: string }> } }) => r.json().nodes.map((n) => n.label).sort();

describe("tags", () => {
  it("adds, dedupes ignoring case, lists with counts, and removes", async () => {
    const { alice, A, doc } = await setup();
    const d1 = await doc(A, "One", NN);
    const d2 = await doc(A, "Two", NN);
    const t = await alice.post(`/api/documents/${d1}/tags`, { name: "  Deep   Learning " });
    expect(t.statusCode).toBe(201);
    expect(t.json()).toMatchObject({ name: "Deep Learning" });
    expect((await alice.post(`/api/documents/${d1}/tags`, { name: "deep learning" })).statusCode).toBe(200);
    expect((await alice.post(`/api/documents/${d2}/tags`, { name: "DEEP LEARNING" })).json().id).toBe(t.json().id);
    expect((await alice.get("/api/tags")).json().tags).toEqual([{ id: t.json().id, name: "Deep Learning", count: 2 }]);
    expect((await alice.get(`/api/documents/${d1}/tags`)).json().tags).toHaveLength(1);
    expect((await alice.del(`/api/documents/${d1}/tags/${t.json().id}`)).statusCode).toBe(204);
    expect((await alice.get("/api/tags")).json().tags[0].count).toBe(1);
    expect((await alice.del(`/api/documents/${d1}/tags/${t.json().id}`)).statusCode).toBe(404);
  });

  it("validates names, enforces limits, renames and deletes", async () => {
    const { alice, A, doc } = await setup();
    const d = await doc(A, "One", NN);
    for (const name of ["", "   ", "x".repeat(41)]) expect((await alice.post(`/api/documents/${d}/tags`, { name })).statusCode, name).toBe(400);
    expect((await alice.post(`/api/documents/${d}/tags`, { name: 5 })).statusCode).toBe(400);
    expect((await alice.post(`/api/documents/${d}/tags`, { name: "ok", extra: 1 })).statusCode).toBe(400);
    expect((await alice.post(`/api/documents/${d}/tags`, { name: "a\u0000b" })).json().name).toBe("a b");
    for (let i = 0; i < 29; i++) await alice.post(`/api/documents/${d}/tags`, { name: `t${i}` });
    const over = await alice.post(`/api/documents/${d}/tags`, { name: "one-too-many" });
    expect(over.statusCode).toBe(429);
    const t = (await alice.get("/api/tags")).json().tags[0];
    expect((await alice.patch(`/api/tags/${t.id}`, { name: "t1" })).statusCode).toBe(409);
    expect((await alice.patch(`/api/tags/${t.id}`, { name: "renamed" })).json()).toEqual({ id: t.id, name: "renamed" });
    expect((await alice.del(`/api/tags/${t.id}`)).statusCode).toBe(204);
    expect((await alice.get(`/api/documents/${d}/tags`)).json().tags.find((x: { id: string }) => x.id === t.id)).toBeUndefined();
  });

  it("is private, works on public documents, and follows the document", async () => {
    const { alice, bob, anon, A, doc, db } = await setup();
    const pub = await doc(null, "Public", NN);
    const mine = await doc(A, "Mine", NN);
    const t = await alice.post(`/api/documents/${pub}/tags`, { name: "shared-topic" });
    expect(t.statusCode).toBe(201);
    expect((await bob.get(`/api/documents/${pub}/tags`)).json().tags).toEqual([]);
    expect((await bob.get("/api/tags")).json().tags).toEqual([]);
    expect((await bob.post(`/api/documents/${mine}/tags`, { name: "x" })).statusCode).toBe(404);
    expect((await bob.del(`/api/documents/${pub}/tags/${t.json().id}`)).statusCode).toBe(404);
    expect((await bob.del(`/api/tags/${t.json().id}`)).statusCode).toBe(404);
    expect((await anon.get("/api/tags")).statusCode).toBe(401);
    await alice.post(`/api/documents/${mine}/tags`, { name: "gone" });
    await alice.del(`/api/documents/${mine}`);
    expect((db.prepare("SELECT COUNT(*) AS n FROM taggings WHERE target_id = ?").get(mine) as { n: number }).n).toBe(0);
  });

  it("filters the library by tag", async () => {
    const { alice, A, doc } = await setup();
    const a = await doc(A, "Alpha", NN);
    const b = await doc(A, "Bravo", CASTLE);
    await save(alice, a, b);
    await alice.post(`/api/documents/${a}/tags`, { name: "ml" });
    expect((await alice.get("/api/library?tag=ML")).json().items.map((i: { title: string }) => i.title)).toEqual(["Alpha"]);
    expect((await alice.get("/api/library?tag=none")).json().items).toEqual([]);
    expect((await alice.get("/api/library")).json().items).toHaveLength(2);
  });
});

describe("links", () => {
  it("links two visible documents once, in either direction", async () => {
    const { alice, A, doc } = await setup();
    const a = await doc(A, "A", NN);
    const b = await doc(null, "B", CASTLE);
    const body = { fromType: "document", fromId: a, toType: "document", toId: b };
    const made = await alice.post("/api/links", { ...body, label: "contrasts with" });
    expect(made.statusCode).toBe(201);
    expect(made.json()).toMatchObject({ fromId: a, toId: b, label: "contrasts with" });
    const again = await alice.post("/api/links", { ...body, fromId: b, toId: a });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(made.json().id);
    expect((await alice.get(`/api/links?documentId=${b}`)).json().links).toHaveLength(1);
    expect((await alice.del(`/api/links/${made.json().id}`)).statusCode).toBe(204);
    expect((await alice.get("/api/links")).json().links).toEqual([]);
  });

  it("rejects bad links and anything you cannot see", async () => {
    const { alice, bob, A, B, doc, anon } = await setup();
    const mine = await doc(A, "Mine", NN);
    const pub = await doc(null, "Pub", CASTLE);
    const bobs = await doc(B, "Bobs", COOK);
    const link = (fromId: string, toId: string, extra: object = {}) => alice.post("/api/links", { fromType: "document", fromId, toType: "document", toId, ...extra });
    expect((await link(mine, mine)).statusCode).toBe(400);
    expect((await link(mine, bobs)).statusCode).toBe(404);
    expect((await link(mine, "nope")).statusCode).toBe(404);
    expect((await link(mine, pub, { toType: "annotation" })).statusCode).toBe(400);
    expect((await link(mine, pub, { userId: "x" })).statusCode).toBe(400);
    expect((await anon.post("/api/links", { fromType: "document", fromId: mine, toType: "document", toId: pub })).statusCode).toBe(401);
    const ok = await link(mine, pub);
    expect((await bob.del(`/api/links/${ok.json().id}`)).statusCode).toBe(404);
    expect((await bob.get("/api/links")).json().links).toEqual([]);
  });

  it("goes away with the document", async () => {
    const { alice, A, doc } = await setup();
    const a = await doc(A, "A", NN);
    const b = await doc(A, "B", CASTLE);
    await alice.post("/api/links", { fromType: "document", fromId: a, toType: "document", toId: b });
    await alice.del(`/api/documents/${b}`);
    expect((await alice.get("/api/links")).json().links).toEqual([]);
  });
});

describe("graph", () => {
  async function library() {
    const s = await setup();
    const nn1 = await s.doc(s.A, "NN one", NN, { metadata: { authors: ["Ada Lovelace"] }, publishedAt: "2020-05-01" });
    const nn2 = await s.doc(s.A, "NN two", NN + " momentum", { metadata: { authors: ["ada lovelace", "Bo"] } });
    const castle = await s.doc(s.A, "Castles", CASTLE);
    const bread = await s.doc(null, "Bread", COOK);
    await save(s.alice, nn1, nn2, castle, bread);
    return { ...s, nn1, nn2, castle, bread };
  }

  it("shows library documents with status, highlights and tags, and similar edges only between close ones", async () => {
    const s = await library();
    await s.alice.post(`/api/library/${s.nn1}/progress`, { pageCount: 10, pagesRead: [1, 2, 3], position: { page: 3, offset: 0 } });
    await s.alice.post("/api/annotations", { documentId: s.nn1, kind: "highlight", anchor: { type: "pdf", page: 1, quote: "q" } });
    await s.alice.post(`/api/documents/${s.nn1}/tags`, { name: "optim" });
    const g = GraphResponse.parse((await s.alice.get("/api/graph?scope=library")).json());
    expect(g.nodes).toHaveLength(4);
    const n1 = g.nodes.find((n) => n.id === s.nn1)!;
    expect(n1).toMatchObject({ type: "document", label: "NN one", year: 2020, status: "reading", percent: 30, highlights: 1, tags: ["optim"] });
    const similar = g.edges.filter((e) => e.type === "similar");
    expect(similar).toHaveLength(1);
    expect([similar[0]!.source, similar[0]!.target].sort()).toEqual([s.nn1, s.nn2].sort());
    expect(similar[0]!.weight).toBeGreaterThan(0.6);
  });

  it("derives tag, author and link edges and honours the types filter", async () => {
    const s = await library();
    for (const d of [s.nn1, s.castle]) await s.alice.post(`/api/documents/${d}/tags`, { name: "reading-group" });
    await s.alice.post("/api/links", { fromType: "document", fromId: s.castle, toType: "document", toId: s.bread });
    const all = GraphResponse.parse((await s.alice.get("/api/graph")).json());
    const kinds = (t: string) => all.edges.filter((e) => e.type === t);
    expect(kinds("tag")).toHaveLength(1);
    expect(kinds("author")).toHaveLength(1);
    expect(kinds("author")[0]!.weight).toBe(1);
    expect(kinds("link")).toHaveLength(1);
    const only = GraphResponse.parse((await s.alice.get("/api/graph?types=link,bogus")).json());
    expect(new Set(only.edges.map((e) => e.type))).toEqual(new Set(["link"]));
    expect(GraphResponse.parse((await s.alice.get("/api/graph?types=bogus")).json()).edges).toEqual([]);
  });

  it("scope=read keeps only papers you have started", async () => {
    const s = await library();
    await s.alice.post(`/api/library/${s.castle}/progress`, { pageCount: 4, pagesRead: [1] });
    expect(names(await s.alice.get("/api/graph?scope=read"))).toEqual(["Castles"]);
    expect(names(await s.alice.get("/api/graph?scope=library"))).toHaveLength(4);
  });

  it("centres on a document and limits depth", async () => {
    const s = await library();
    await s.alice.post("/api/links", { fromType: "document", fromId: s.nn2, toType: "document", toId: s.castle });
    await s.alice.post("/api/links", { fromType: "document", fromId: s.castle, toType: "document", toId: s.bread });
    expect(names(await s.alice.get(`/api/graph?center=${s.nn1}&depth=1&types=similar,link`))).toEqual(["NN one", "NN two"]);
    expect(names(await s.alice.get(`/api/graph?center=${s.nn1}&depth=2&types=similar,link`))).toEqual(["Castles", "NN one", "NN two"]);
    expect(names(await s.alice.get(`/api/graph?center=${s.nn1}&depth=3&types=similar,link`))).toHaveLength(4);
    expect((await s.alice.get("/api/graph?center=missing")).statusCode).toBe(404);
  });

  it("is private and never reveals other people's documents", async () => {
    const s = await library();
    const secret = await s.doc(s.B, "Bob secret", NN);
    await save(s.bob, secret);
    expect(names(await s.alice.get("/api/graph"))).not.toContain("Bob secret");
    expect(names(await s.bob.get("/api/graph"))).toEqual(["Bob secret"]);
    expect((await s.bob.get(`/api/graph?center=${s.nn1}`)).statusCode).toBe(404);
    expect((await s.anon.get("/api/graph")).statusCode).toBe(401);
    const noEdgesToBob = GraphResponse.parse((await s.alice.get("/api/graph")).json()).edges.some((e) => e.source === secret || e.target === secret);
    expect(noEdgesToBob).toBe(false);
  });

  it("shows an unsaved centre document", async () => {
    const s = await library();
    const other = await s.doc(null, "Public NN", NN + " dropout");
    const g = GraphResponse.parse((await s.alice.get(`/api/graph?center=${other}&depth=1&types=similar`)).json());
    expect(g.nodes.map((n) => n.id)).toContain(other);
    expect(g.nodes.find((n) => n.id === other)!.status).toBeUndefined();
  });

  it("is empty for a new user", async () => {
    const s = await setup();
    expect(GraphResponse.parse((await s.alice.get("/api/graph")).json())).toEqual({ nodes: [], edges: [] });
  });
});

describe("workbench", () => {
  it("is empty for a new user", async () => {
    const { alice } = await setup();
    const w = Workbench.parse((await alice.get("/api/workbench")).json());
    expect(w).toMatchObject({ resume: null, alsoOpen: [], counts: { unread: 0, reading: 0, finished: 0 }, streakDays: 0, olderNote: null });
    expect(w.minutesPerDay).toHaveLength(7);
    expect(w.minutesPerDay.every((d) => d.minutes === 0)).toBe(true);
  });

  it("resumes the latest paper in progress, with its last highlight", async () => {
    const { alice, A, doc } = await setup();
    const a = await doc(A, "First paper", NN, { metadata: { authors: ["Ada"] }, publishedAt: "2019-01-01" });
    const b = await doc(A, "Second paper", CASTLE);
    const c = await doc(A, "Third paper", COOK);
    await save(alice, a, b, c);
    await alice.post(`/api/library/${a}/progress`, { pageCount: 10, pagesRead: [1, 2, 3, 4], position: { page: 4, offset: 0.5 }, secondsDelta: 30 });
    await alice.post("/api/annotations", { documentId: a, kind: "highlight", anchor: { type: "pdf", page: 2, quote: "the key sentence" } });
    await alice.post(`/api/library/${b}/progress`, { pageCount: 4, pagesRead: [1] });
    await alice.post(`/api/library/${a}/progress`, { pagesRead: [5], secondsDelta: 10 });
    const w = Workbench.parse((await alice.get("/api/workbench")).json());
    expect(w.resume).toMatchObject({ documentId: a, title: "First paper", authors: ["Ada"], year: 2019, percent: 50, pageCount: 10, pagesRead: [1, 2, 3, 4, 5], lastPage: 4, lastHighlight: { quote: "the key sentence", page: 2 } });
    expect(w.alsoOpen).toEqual([{ documentId: b, title: "Second paper", percent: 25 }]);
    expect(w.counts).toEqual({ unread: 1, reading: 2, finished: 0 });
  });

  it("totals the week and counts a streak that survives a day not yet read", async () => {
    const { db, A } = await setup();
    const now = new Date("2026-06-10T15:00:00Z");
    const put = (date: string, secs: number) => db.prepare("INSERT INTO reading_days (user_id, date, seconds_read) VALUES (?, ?, ?)").run(A, date, secs);
    put("2026-06-09", 600); put("2026-06-08", 90); put("2026-06-07", 30); put("2026-06-04", 3600);
    const w = buildWorkbench(db, A, now);
    expect(w.minutesPerDay.map((d) => d.date)).toEqual(["2026-06-04", "2026-06-05", "2026-06-06", "2026-06-07", "2026-06-08", "2026-06-09", "2026-06-10"]);
    expect(w.minutesPerDay.map((d) => d.minutes)).toEqual([60, 0, 0, 1, 2, 10, 0]);
    expect(w.streakDays).toBe(3);
    put("2026-06-10", 5);
    expect(buildWorkbench(db, A, now).streakDays).toBe(4);
    db.prepare("DELETE FROM reading_days WHERE date = '2026-06-09'").run();
    expect(buildWorkbench(db, A, now).streakDays).toBe(1);
  });

  it("brings back a note from over two weeks ago, the same one all day", async () => {
    const { db, A, doc } = await setup();
    const d = await doc(A, "Old paper", NN);
    const ins = db.prepare("INSERT INTO annotations (id, user_id, document_id, kind, body_md, created_at) VALUES (?, ?, ?, 'note', ?, ?)");
    ins.run("n-new", A, d, "recent", new Date().toISOString());
    expect(buildWorkbench(db, A).olderNote).toBeNull();
    ins.run("n-old", A, d, "from last month", new Date(Date.now() - 30 * 86_400_000).toISOString());
    const w = buildWorkbench(db, A);
    expect(w.olderNote).toEqual({ body: "from last month", documentId: d, title: "Old paper" });
    expect(buildWorkbench(db, A, new Date(Date.now() + 3_600_000)).olderNote?.body).toBe("from last month");
  });

  it("only counts your own reading", async () => {
    const { alice, bob, A, doc } = await setup();
    const d = await doc(null, "Public", NN);
    await alice.post(`/api/library/${d}/progress`, { pagesRead: [1], pageCount: 2, secondsDelta: 30 });
    void A;
    const w = Workbench.parse((await bob.get("/api/workbench")).json());
    expect(w.resume).toBeNull();
    expect(w.counts.reading).toBe(0);
  });
});

describe("related papers", () => {
  it("finds close papers among public and your own, never other people's private ones", async () => {
    const { alice, anon, A, B, doc } = await setup();
    const base = await doc(null, "Base", NN);
    await doc(null, "Near public", NN + " momentum");
    await doc(A, "Near mine", NN + " dropout");
    await doc(B, "Near but Bob's", NN + " adam");
    await doc(null, "Far", CASTLE);
    const r = RelatedList.parse((await alice.get(`/api/documents/${base}/related`)).json()).related;
    expect(r.map((x) => x.title).sort()).toEqual(["Near mine", "Near public"]);
    expect(RelatedList.parse((await anon.get(`/api/documents/${base}/related`)).json()).related.map((x) => x.title)).toEqual(["Near public"]);
    expect(r.find((x) => x.title === "Base")).toBeUndefined();
  });

  it("404s for documents you cannot see, and is empty when nothing is close", async () => {
    const { alice, B, A, doc } = await setup();
    const bobs = await doc(B, "Bobs", NN);
    expect((await alice.get(`/api/documents/${bobs}/related`)).statusCode).toBe(404);
    const lonely = await doc(A, "Lonely", COOK);
    expect((await alice.get(`/api/documents/${lonely}/related`)).json()).toEqual({ related: [] });
  });

  it("follows a document whose text changes", async () => {
    const { alice, A, doc, db } = await setup();
    const a = await doc(A, "A", NN);
    const b = await doc(null, "B", NN + " x");
    expect((await alice.get(`/api/documents/${a}/related`)).json().related.map((x: { documentId: string }) => x.documentId)).toEqual([b]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM document_vectors").get() as { n: number }).n).toBeGreaterThan(0);
    db.prepare("DELETE FROM document_chunks WHERE document_id = ?").run(b);
    expect((db.prepare("SELECT COUNT(*) AS n FROM document_vectors WHERE document_id = ?").get(b) as { n: number }).n).toBe(0);
  });
});

describe("read next", () => {
  it("needs a few papers in the library first", async () => {
    const { alice, A, doc } = await setup();
    await save(alice, await doc(A, "One", NN), await doc(A, "Two", NN + " x"));
    expect(NextRecommendation.parse((await alice.get("/api/recommendations/next")).json())).toEqual({ recommendation: null });
  });

  it("suggests the unread paper closest to what you finished, and says why", async () => {
    const { alice, A, doc } = await setup();
    const f1 = await doc(A, "Finished one", NN);
    const f2 = await doc(A, "Finished two", NN + " momentum");
    const near = await doc(A, "Unread near", NN + " dropout");
    const far = await doc(A, "Unread far", CASTLE);
    await save(alice, f1, f2, near, far);
    for (const d of [f1, f2]) await alice.post(`/api/library/${d}/progress`, { pageCount: 2, pagesRead: [1, 2] });
    const rec = NextRecommendation.parse((await alice.get("/api/recommendations/next")).json()).recommendation!;
    expect(rec.documentId).toBe(near);
    expect(rec.because.map((b) => b.documentId).sort()).toEqual([f1, f2].sort());
  });

  it("recommends nothing rather than something weak", async () => {
    const { alice, A, doc } = await setup();
    const f1 = await doc(A, "Finished", NN);
    const f2 = await doc(A, "Finished two", NN + " x");
    const u = await doc(A, "Unread unrelated", COOK);
    await save(alice, f1, f2, u);
    for (const d of [f1, f2]) await alice.post(`/api/library/${d}/progress`, { pageCount: 1, pagesRead: [1] });
    expect((await alice.get("/api/recommendations/next")).json()).toEqual({ recommendation: null });
  });

  it("never uses another user's library", async () => {
    const { alice, bob, A, B, doc } = await setup();
    const shared = await doc(null, "Shared public", NN);
    const f1 = await doc(A, "A finished", NN + " a"); const f2 = await doc(A, "A finished 2", NN + " b");
    await save(alice, f1, f2, shared);
    for (const d of [f1, f2]) await alice.post(`/api/library/${d}/progress`, { pageCount: 1, pagesRead: [1] });
    expect((await alice.get("/api/recommendations/next")).json().recommendation.documentId).toBe(shared);
    await save(bob, shared, await doc(B, "b1", COOK), await doc(B, "b2", CASTLE));
    expect((await bob.get("/api/recommendations/next")).json()).toEqual({ recommendation: null });
  });
});

describe("tag suggestions", () => {
  it("suggests tags used by at least two similar tagged papers, minus ones already on it", async () => {
    const { alice, A, doc } = await setup();
    const t1 = await doc(A, "T1", NN + " a"); const t2 = await doc(A, "T2", NN + " b"); const t3 = await doc(A, "T3", NN + " c");
    const target = await doc(A, "Target", NN);
    const far = await doc(A, "Far", CASTLE);
    for (const d of [t1, t2]) { await alice.post(`/api/documents/${d}/tags`, { name: "optimisation" }); }
    await alice.post(`/api/documents/${t3}/tags`, { name: "one-vote" });
    await alice.post(`/api/documents/${t1}/tags`, { name: "Gradients" });
    await alice.post(`/api/documents/${t2}/tags`, { name: "gradients" });
    await alice.post(`/api/documents/${far}/tags`, { name: "castles" });
    const s = TagSuggestions.parse((await alice.get(`/api/documents/${target}/tag-suggestions`)).json()).suggestions;
    expect(new Set(s.map((x) => x.name.toLowerCase()))).toEqual(new Set(["optimisation", "gradients"]));
    expect(s.every((x) => x.votes === 2)).toBe(true);
    await alice.post(`/api/documents/${target}/tags`, { name: "OPTIMISATION" });
    expect(TagSuggestions.parse((await alice.get(`/api/documents/${target}/tag-suggestions`)).json()).suggestions.map((x) => x.name.toLowerCase())).toEqual(["gradients"]);
  });

  it("uses only your own tags, and 404s for documents you cannot see", async () => {
    const { alice, bob, A, B, doc } = await setup();
    const mine = await doc(A, "Mine", NN);
    for (const t of ["x", "y"]) await bob.post(`/api/documents/${await doc(null, `P${t}`, NN + " " + t)}/tags`, { name: "bobs-tag" });
    expect((await alice.get(`/api/documents/${mine}/tag-suggestions`)).json()).toEqual({ suggestions: [] });
    const bobsDoc = await doc(B, "Bobs", NN);
    expect((await alice.get(`/api/documents/${bobsDoc}/tag-suggestions`)).statusCode).toBe(404);
  });
});

describe("search extras", () => {
  it("marks results as familiar or new relative to your library", async () => {
    const { alice, anon, A, doc } = await setup();
    await save(alice, await doc(A, "Lib one", NN), await doc(A, "Lib two", NN + " x"), await doc(A, "Lib three", NN + " y"));
    const fam = await doc(null, "Familiar paper", NN + " z");
    const fresh = await doc(null, "Fresh paper", CASTLE + " fortress");
    const res = SearchResponse.parse((await alice.get("/api/search?q=paper&limit=10&mode=bm25")).json());
    const by = (id: string) => res.results.find((r) => r.documentId === id);
    expect(by(fam)?.novelty?.kind).toBe("familiar");
    expect(by(fam)?.novelty?.because.length).toBeGreaterThan(0);
    expect(by(fresh)?.novelty).toEqual({ kind: "new", because: [] });
    const anonRes = SearchResponse.parse((await anon.get("/api/search?q=paper&mode=bm25")).json());
    expect(anonRes.results.every((r) => r.novelty === undefined)).toBe(true);
  });

  it("says nothing about novelty until you have a few papers saved", async () => {
    const { alice, A, doc } = await setup();
    await save(alice, await doc(A, "Only one", NN));
    await doc(null, "Another paper", CASTLE);
    const res = SearchResponse.parse((await alice.get("/api/search?q=paper&mode=bm25")).json());
    expect(res.results.length).toBeGreaterThan(0);
    expect(res.results.every((r) => r.novelty === undefined)).toBe(true);
  });

  it("searches your own notes with scope=notes", async () => {
    const { alice, bob, anon, A, doc } = await setup();
    const d = await doc(A, "Source paper", NN);
    await alice.post("/api/annotations", { documentId: d, kind: "highlight", bodyMd: "interesting zebra point", anchor: { type: "pdf", page: 4, quote: "stripes are camouflage" } });
    await alice.post("/api/annotations", { documentId: d, kind: "note", bodyMd: "whole-paper zebra summary" });
    const r = NoteSearchResponse.parse((await alice.get("/api/search?scope=notes&q=zebra&limit=20")).json()).results;
    expect(r).toHaveLength(2);
    expect(r.find((x) => x.page === 4)).toMatchObject({ documentId: d, title: "Source paper", quote: "stripes are camouflage", text: "interesting zebra point" });
    expect(r.find((x) => x.page === null)).toMatchObject({ text: "whole-paper zebra summary" });
    expect(NoteSearchResponse.parse((await alice.get("/api/search?scope=notes&q=camouflage")).json()).results).toHaveLength(1);
    expect((await bob.get("/api/search?scope=notes&q=zebra")).json()).toEqual({ results: [] });
    expect((await anon.get("/api/search?scope=notes&q=zebra")).statusCode).toBe(401);
    expect((await alice.get("/api/search?scope=notes")).statusCode).toBe(400);
    expect((await alice.get("/api/search?scope=notes&q=%22%20OR%20NEAR(")).statusCode).toBe(200);
  });

  it("export includes tags and links", async () => {
    const { alice, A, doc } = await setup();
    const a = await doc(A, "A", NN); const b = await doc(A, "B", CASTLE);
    await alice.post(`/api/documents/${a}/tags`, { name: "exported-tag" });
    await alice.post("/api/links", { fromType: "document", fromId: a, toType: "document", toId: b, label: "exported-link" });
    const out = JSON.stringify((await alice.get("/api/me/export")).json());
    expect(out).toContain("exported-tag");
    expect(out).toContain("exported-link");
  });

  it("account deletion removes tags, links and cached vectors tied to the user", async () => {
    const { alice, A, doc, db } = await setup();
    const a = await doc(A, "A", NN); const b = await doc(A, "B", CASTLE);
    await alice.post(`/api/documents/${a}/tags`, { name: "t" });
    await alice.post("/api/links", { fromType: "document", fromId: a, toType: "document", toId: b });
    await alice.get(`/api/documents/${a}/related`);
    expect((await alice.del("/api/me")).statusCode).toBe(204);
    for (const t of ["tags", "taggings", "links", "document_vectors"]) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n, t).toBe(0);
    }
  });
});
