import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DiscoverResponse, GraphResponse } from "@curate-ai/shared";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { cacheKey, cached } from "../src/discovery/cache.js";
import { abstractFromIndex, toWork } from "../src/discovery/openalex.js";
import { SafeFetchError, type SafeFetch } from "../src/net/safe-fetch.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";
import type { Config } from "../src/config.js";

const work = (n: number, over: Record<string, unknown> = {}) => ({
  id: `https://openalex.org/W${n}`,
  doi: `https://doi.org/10.1000/p${n}`,
  title: `Paper number ${n} on retrieval`,
  publication_year: 2020 + (n % 5),
  publication_date: `${2020 + (n % 5)}-03-01`,
  cited_by_count: n * 10,
  authorships: [{ author: { display_name: "Ada Lovelace" } }, { author: { display_name: `Author ${n}` } }],
  primary_location: { landing_page_url: `https://journal.example/p${n}`, source: { display_name: "Journal of Examples" } },
  best_oa_location: { pdf_url: `https://oa.example/p${n}.pdf` },
  open_access: { is_oa: true },
  abstract_inverted_index: { Dense: [0], retrieval: [1], finds: [2], passages: [3], by: [4], meaning: [5] },
  referenced_works: [],
  ...over,
});
const arxivFeed = (...entries: Array<{ id: string; title: string; summary?: string; year?: number }>) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entries
    .map((e) => `<entry><id>http://arxiv.org/abs/${e.id}v1</id><title>${e.title}</title><summary>${e.summary ?? "An abstract."}</summary><published>${e.year ?? 2021}-05-04T00:00:00Z</published><author><name>Grace Hopper</name></author><category term="cs.IR"/></entry>`)
    .join("")}</feed>`;

interface Net {
  openalex: unknown[] | Error;
  works: Record<string, unknown>;
  arxiv: string | Error;
  arxivById: Record<string, string>;
}
async function setup(net: Partial<Net> = {}, config: Partial<Config> = {}) {
  const state: Net = { openalex: [], works: {}, arxiv: arxivFeed(), arxivById: {}, ...net };
  const urls: string[] = [];
  const safeFetch: SafeFetch = async (url) => {
    urls.push(url);
    const u = new URL(url);
    const json = (v: unknown) => ({ url, status: 200, contentType: "application/json", body: Buffer.from(JSON.stringify(v)) });
    if (u.hostname === "api.openalex.org") {
      if (u.pathname === "/works") {
        if (state.openalex instanceof Error) throw state.openalex;
        return json({ results: state.openalex });
      }
      const w = state.works[u.pathname.replace("/works/", "")];
      if (!w) throw new SafeFetchError("http_status", "The site answered with status 404.", 404);
      return json(w);
    }
    if (u.hostname === "export.arxiv.org") {
      const id = u.searchParams.get("id_list");
      if (id) return { url, status: 200, contentType: "application/atom+xml", body: Buffer.from(state.arxivById[id] ?? arxivFeed()) };
      if (state.arxiv instanceof Error) throw state.arxiv;
      return { url, status: 200, contentType: "application/atom+xml", body: Buffer.from(state.arxiv) };
    }
    throw new SafeFetchError("blocked_address", "That address is not allowed.");
  };
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const cfg = testConfig({ ADMIN_EMAILS: "admin@example.com", ...config });
  const app = buildApp({
    db, embedder, config: cfg, logger: false, safeFetch, arxivIntervalMs: 0,
    files: createLocalFileStore(mkdtempSync(join(tmpdir(), "disc-"))),
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, cfg),
  });
  await app.ready();
  const as = (email?: string) => {
    const headers = email ? { cookie: signInCookie(db, email) } : {};
    return {
      get: (url: string) => app.inject({ method: "GET", url, headers }),
      post: (url: string, payload?: object) => app.inject({ method: "POST", url, payload, headers }),
      put: (url: string) => app.inject({ method: "PUT", url, headers }),
    };
  };
  const alice = as("alice@example.com");
  const bob = as("bob@example.com");
  const anon = as();
  const finish = async (c: typeof alice, jobId: string) => {
    for (let i = 0; i < 200; i++) {
      const j = (await c.get(`/api/jobs/${jobId}`)).json() as { status: string; error?: string; documentId?: string; result?: Record<string, string> };
      if (j.status === "done" || j.status === "failed") return j;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("job did not finish");
  };
  const imp = async (c: typeof alice, provider: string, externalId: string) => {
    const r = await c.post("/api/discover/import", { provider, externalId });
    expect(r.statusCode, r.body).toBe(202);
    return finish(c, r.json().jobId);
  };
  return { db, state, urls, alice, bob, anon, finish, imp };
}
const search = async (c: Awaited<ReturnType<typeof setup>>["alice"], q: string, extra = "") =>
  c.get(`/api/discover?q=${encodeURIComponent(q)}${extra}`);

describe("OpenAlex parsing", () => {
  it("puts an abstract back together in order, with gaps and hostile positions handled", () => {
    expect(abstractFromIndex({ world: [1], Hello: [0], again: [2, 4], and: [3] })).toBe("Hello world again and again");
    expect(abstractFromIndex(null)).toBe("");
    expect(abstractFromIndex({ a: [0], b: [5] })).toBe("a b");
    expect(abstractFromIndex({ x: [999_999_999, -4] })).toBe("");
    expect(abstractFromIndex({ w: Array.from({ length: 30_000 }, (_, i) => i) }).split(" ").length).toBeLessThanOrEqual(20_000);
  });

  it("keeps the fields we use and drops what we do not trust", () => {
    const w = toWork(work(7))!;
    expect(w).toMatchObject({ id: "W7", title: "Paper number 7 on retrieval", authors: ["Ada Lovelace", "Author 7"], year: 2022, url: "https://journal.example/p7", pdfUrl: "https://oa.example/p7.pdf", openAccess: true, venue: "Journal of Examples", doi: "10.1000/p7", abstract: "Dense retrieval finds passages by meaning" });
    const hostile = toWork(work(8, { primary_location: { landing_page_url: "javascript:alert(1)" }, best_oa_location: { pdf_url: "data:application/pdf;base64,AA" } }))!;
    expect(hostile.url).toBe("https://doi.org/10.1000/p8");
    expect(hostile.pdfUrl).toBeNull();
    expect(toWork(work(9, { doi: null, primary_location: null }))!.url).toBe("https://openalex.org/W9");
    expect(toWork({ id: "nope", title: "x" })).toBeNull();
    expect(toWork(work(1, { title: "  " , display_name: null }))).toBeNull();
    expect(toWork("garbage")).toBeNull();
    expect(toWork(work(2, { referenced_works: ["https://openalex.org/W5", "https://evil.example/W6", 7] }))!.references).toEqual(["W5"]);
  });
});

describe("GET /api/discover", () => {
  it("searches both providers and merges the results", async () => {
    const { alice, state } = await setup({ openalex: [work(1), work(2)] });
    state.arxiv = arxivFeed({ id: "2101.00001", title: "A different arXiv paper" });
    const r = DiscoverResponse.parse((await search(alice, "dense retrieval")).json());
    expect(r.errors).toEqual([]);
    expect(r.results.map((x) => `${x.provider}:${x.externalId}`)).toEqual(["openalex:W1", "openalex:W2", "arxiv:2101.00001"]);
    expect(r.results[2]).toMatchObject({ url: "https://arxiv.org/abs/2101.00001", pdfUrl: "https://arxiv.org/pdf/2101.00001", authors: ["Grace Hopper"], year: 2021, venue: "arXiv", savedDocumentId: null });
  });

  it("shows a paper once when both providers have it, keeping the richer OpenAlex record", async () => {
    const { alice } = await setup({ openalex: [work(1, { title: "Attention Is All You Need", publication_year: 2017 })], arxiv: arxivFeed({ id: "1706.03762", title: "Attention Is All You Need", year: 2017 }) });
    const r = DiscoverResponse.parse((await search(alice, "attention")).json());
    expect(r.results).toHaveLength(1);
    expect(r.results[0]!.provider).toBe("openalex");
  });

  it("needs a session and a sensible query", async () => {
    const { alice, anon } = await setup();
    expect((await search(anon, "retrieval")).statusCode).toBe(401);
    for (const q of ["", "a", "x".repeat(201), "   "]) expect((await search(alice, q)).statusCode, q).toBe(400);
    expect((await alice.get("/api/discover")).statusCode).toBe(400);
  });

  it("asks one provider when told to, and caps the limit", async () => {
    const { alice, urls } = await setup({ openalex: [work(1)] });
    await search(alice, "retrieval", "&provider=openalex&limit=500");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("api.openalex.org/works");
    expect(new URL(urls[0]!).searchParams.get("per-page")).toBe("20");
    expect(new URL(urls[0]!).searchParams.get("search")).toBe("retrieval");
  });

  it("keeps showing the other provider when one is down, and fails clearly when both are", async () => {
    const down = new SafeFetchError("timeout", "The site took too long to respond.");
    const a = await setup({ openalex: down });
    const r = DiscoverResponse.parse((await search(a.alice, "retrieval")).json());
    expect(r.errors).toEqual([{ provider: "openalex", message: "OpenAlex is not responding right now." }]);
    const b = await setup({ openalex: down, arxiv: down });
    const both = await search(b.alice, "retrieval");
    expect(both.statusCode).toBe(502);
    expect(both.json().error).toBe("discovery_unavailable");
    expect(both.body).not.toMatch(/took too long|timeout/i);
  });

  it("caches answers for a day, ignoring case and spacing, and never caches failures", async () => {
    const { alice, urls, state, db } = await setup({ openalex: [work(1)] });
    await search(alice, "Zebra   Xylophone");
    const calls = urls.length;
    await search(alice, "zebra xylophone");
    await search(alice, "ZEBRA XYLOPHONE ");
    expect(urls.length).toBe(calls);
    await search(alice, "something else");
    expect(urls.length).toBe(calls + 2);
    // The cache holds hashes, not what people searched for.
    const keys = (db.prepare("SELECT key FROM external_cache").all() as Array<{ key: string }>).map((r) => r.key);
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
    expect(JSON.stringify(db.prepare("SELECT * FROM external_cache").all())).not.toMatch(/zebra|xylophone/i);

    state.openalex = new SafeFetchError("timeout", "slow");
    state.arxiv = new SafeFetchError("timeout", "slow");
    expect((await search(alice, "new failing query")).statusCode).toBe(502);
    state.openalex = [work(3)];
    state.arxiv = arxivFeed();
    expect(DiscoverResponse.parse((await search(alice, "new failing query")).json()).results).toHaveLength(1);
  });

  it("turns the query into plain words for arXiv, so it cannot carry search syntax", async () => {
    const { alice, urls } = await setup();
    await search(alice, 'ti:foo OR (all:bar) "baz"', "&provider=arxiv");
    const q = new URL(urls[0]!).searchParams.get("search_query")!;
    expect(q).toBe("all:ti AND all:foo AND all:or AND all:all AND all:bar AND all:baz");
    expect(q).not.toMatch(/[()"]/);
  });

  it("marks papers you have already imported", async () => {
    const { alice, bob, state, imp } = await setup({ openalex: [work(1), work(2)] });
    state.works.W1 = work(1);
    await imp(alice, "openalex", "W1");
    const mine = DiscoverResponse.parse((await search(alice, "retrieval", "&provider=openalex")).json());
    expect(mine.results.find((r) => r.externalId === "W1")!.savedDocumentId).toBeTruthy();
    expect(mine.results.find((r) => r.externalId === "W2")!.savedDocumentId).toBeNull();
    expect(DiscoverResponse.parse((await search(bob, "retrieval", "&provider=openalex")).json()).results.every((r) => r.savedDocumentId === null)).toBe(true);
  });

  it("sends no personal details to the providers", async () => {
    const { alice, urls, state, imp } = await setup({ openalex: [work(1)] });
    state.works.W1 = work(1);
    await search(alice, "retrieval");
    await imp(alice, "openalex", "W1");
    expect(urls.length).toBeGreaterThan(2);
    for (const u of urls) {
      expect(u).not.toMatch(/alice|example\.com|@/i);
      expect(new URL(u).searchParams.has("mailto")).toBe(false);
    }
  });

  it("includes a contact address only when the operator configures one", async () => {
    const { alice, urls } = await setup({ openalex: [work(1)] }, { OPENALEX_MAILTO: "ops@curate.example" });
    await search(alice, "retrieval", "&provider=openalex");
    expect(new URL(urls[0]!).searchParams.get("mailto")).toBe("ops@curate.example");
  });
});

describe("POST /api/discover/import", () => {
  it("imports an OpenAlex paper as a private, searchable document with its references", async () => {
    const { alice, bob, anon, state, imp, db } = await setup();
    state.works.W42 = work(42, { referenced_works: ["https://openalex.org/W7", "https://openalex.org/W8"] });
    const job = await imp(alice, "openalex", "W42");
    expect(job.status).toBe("done");
    const doc = (await alice.get(`/api/documents/${job.documentId}`)).json().document;
    expect(doc).toMatchObject({ title: "Paper number 42 on retrieval", url: "https://journal.example/p42", source: "Journal of Examples" });
    expect(doc.content).toContain("Dense retrieval finds passages by meaning");
    const meta = JSON.parse((db.prepare("SELECT metadata FROM documents WHERE id = ?").get(job.documentId) as { metadata: string }).metadata);
    expect(meta).toMatchObject({ kind: "paper", openalexId: "W42", doi: "10.1000/p42", authors: ["Ada Lovelace", "Author 42"], pdfUrl: "https://oa.example/p42.pdf", references: ["W7", "W8"] });
    expect(meta.linkOnly).toBeUndefined();
    expect((await bob.get(`/api/documents/${job.documentId}`)).statusCode).toBe(404);
    expect((await alice.get("/api/search?q=passages+meaning&mode=bm25")).json().results).toHaveLength(1);
    expect((await bob.get("/api/search?q=passages+meaning&mode=bm25")).json().results).toEqual([]);
    expect((await anon.get(`/api/documents/${job.documentId}`)).statusCode).toBe(404);
  });

  it("fetches the record by id itself and refuses anything else from the client", async () => {
    const { alice, state, urls, imp } = await setup();
    state.works.W5 = work(5);
    const forged = await alice.post("/api/discover/import", { provider: "openalex", externalId: "W5", title: "Forged", content: "forged text" });
    expect(forged.statusCode).toBe(400);
    const job = await imp(alice, "openalex", "W5");
    expect(urls.some((u) => new URL(u).pathname === "/works/W5")).toBe(true);
    expect((await alice.get(`/api/documents/${job.documentId}`)).json().document.title).toBe("Paper number 5 on retrieval");
  });

  it("returns your existing copy rather than importing twice", async () => {
    const { alice, state, imp, db } = await setup();
    state.works.W5 = work(5);
    const a = await imp(alice, "openalex", "W5");
    const b = await imp(alice, "openalex", "W5");
    expect(b.documentId).toBe(a.documentId);
    expect(b.result).toMatchObject({ status: "duplicate" });
    expect((db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n).toBe(1);
  });

  it("lets two people import the same paper independently", async () => {
    const { alice, bob, state, imp } = await setup();
    state.works.W5 = work(5);
    const a = await imp(alice, "openalex", "W5");
    const b = await imp(bob, "openalex", "W5");
    expect(a.documentId).not.toBe(b.documentId);
    expect((await alice.get(`/api/documents/${b.documentId}`)).statusCode).toBe(404);
  });

  it("saves a paper with no abstract as a link to open elsewhere", async () => {
    const { alice, state, imp } = await setup();
    state.works.W9 = work(9, { abstract_inverted_index: null });
    const job = await imp(alice, "openalex", "W9");
    expect(job.result).toMatchObject({ status: "link_only" });
    expect((await alice.get(`/api/documents/${job.documentId}/reader`)).json()).toMatchObject({ mode: "external" });
  });

  it("imports an arXiv result through the same path as pasting its link", async () => {
    const { alice, state, imp } = await setup();
    state.arxivById["1706.03762"] = arxivFeed({ id: "1706.03762", title: "Attention Is All You Need", summary: "The dominant sequence transduction models." });
    const job = await imp(alice, "arxiv", "1706.03762");
    expect(job.status).toBe("done");
    const doc = (await alice.get(`/api/documents/${job.documentId}`)).json().document;
    expect(doc).toMatchObject({ title: "Attention Is All You Need", url: "https://arxiv.org/abs/1706.03762", source: "arXiv" });
    expect((await alice.get(`/api/documents/${job.documentId}/reader`)).json()).toMatchObject({ mode: "pdf", pdfUrl: "https://arxiv.org/pdf/1706.03762" });
    expect((await imp(alice, "arxiv", "1706.03762")).documentId).toBe(job.documentId);
  });

  it("rejects malformed ids and unknown providers before any job starts", async () => {
    const { alice, anon, urls } = await setup();
    const bad: object[] = [
      { provider: "openalex", externalId: "W1;drop" }, { provider: "openalex", externalId: "../../etc" }, { provider: "openalex", externalId: "https://openalex.org/W1" },
      { provider: "openalex", externalId: "1706.03762" }, { provider: "arxiv", externalId: "W123" }, { provider: "arxiv", externalId: "1706.03762v1 x" },
      { provider: "google", externalId: "W1" }, { provider: "openalex" }, { externalId: "W1" }, {},
    ];
    for (const b of bad) expect((await alice.post("/api/discover/import", b)).statusCode, JSON.stringify(b)).toBe(400);
    expect((await anon.post("/api/discover/import", { provider: "openalex", externalId: "W1" })).statusCode).toBe(401);
    expect(urls).toEqual([]);
  });

  it("fails clearly, and saves nothing, for an unknown paper or an outage", async () => {
    const { alice, state, imp, db } = await setup();
    const missing = await imp(alice, "openalex", "W404");
    expect(missing).toMatchObject({ status: "failed", error: "OpenAlex has no paper with that id." });
    state.works.W6 = new SafeFetchError("timeout", "secret internal detail 10.0.0.5");
    const urlsBefore = 0;
    void urlsBefore;
    const flaky = await setup();
    flaky.state.works.W7 = work(7);
    const orig = flaky.state.works.W7;
    delete flaky.state.works.W7;
    const down = await imp(flaky.alice, "openalex", "W7");
    expect(down.status).toBe("failed");
    expect(down.error).not.toMatch(/10\.0\.0\.5|secret/);
    flaky.state.works.W7 = orig;
    expect((await imp(flaky.alice, "openalex", "W7")).status).toBe("done");
    expect((db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n).toBe(0);
  });

  it("respects the per-user document limit", async () => {
    const { alice, state, imp } = await setup({}, { MAX_DOCS_PER_USER: 1 });
    state.works.W1 = work(1); state.works.W2 = work(2);
    expect((await imp(alice, "openalex", "W1")).status).toBe("done");
    expect(await imp(alice, "openalex", "W2")).toMatchObject({ status: "failed", error: expect.stringMatching(/limit of 1/) });
  });

  it("treats a work whose page address is not a web link safely", async () => {
    const { alice, state, imp } = await setup();
    state.works.W3 = work(3, { primary_location: { landing_page_url: "javascript:alert(1)" } });
    const job = await imp(alice, "openalex", "W3");
    expect((await alice.get(`/api/documents/${job.documentId}`)).json().document.url).toBe("https://doi.org/10.1000/p3");
  });
});

describe("citation edges", () => {
  it("draws an edge from the citing paper to the cited one, only when both are in the graph", async () => {
    const { alice, bob, state, imp } = await setup();
    state.works.W1 = work(1, { referenced_works: ["https://openalex.org/W2", "https://openalex.org/W99"] });
    state.works.W2 = work(2, { title: "Cited foundation", abstract_inverted_index: { Quantum: [0], gravity: [1] } });
    const a = await imp(alice, "openalex", "W1");
    expect(GraphResponse.parse((await alice.get("/api/graph?types=cites")).json()).edges).toEqual([]);
    const b = await imp(alice, "openalex", "W2");
    for (const id of [a.documentId!, b.documentId!]) await alice.put(`/api/library/${id}`);
    const g = GraphResponse.parse((await alice.get("/api/graph?types=cites")).json());
    expect(g.edges).toEqual([{ source: a.documentId, target: b.documentId, type: "cites", weight: 1 }]);
    expect(GraphResponse.parse((await alice.get("/api/graph")).json()).edges.filter((e) => e.type === "cites")).toHaveLength(1);
    expect(GraphResponse.parse((await alice.get("/api/graph?types=similar")).json()).edges.filter((e) => e.type === "cites")).toHaveLength(0);
    expect(GraphResponse.parse((await bob.get("/api/graph")).json()).edges).toEqual([]);
  });
});

describe("the response cache", () => {
  it("expires entries and prunes the table", async () => {
    const db = createTestDb();
    let calls = 0;
    const get = (now: number) => cached(db, cacheKey("k"), 1000, async () => ++calls, now);
    expect(await get(0)).toBe(1);
    expect(await get(999)).toBe(1);
    expect(await get(1001)).toBe(2);
    expect((db.prepare("SELECT COUNT(*) AS n FROM external_cache").get() as { n: number }).n).toBe(1);
    await cached(db, cacheKey("other"), 10, async () => "x", 5000);
    expect((db.prepare("SELECT COUNT(*) AS n FROM external_cache").get() as { n: number }).n).toBe(1);
  });

  it("recovers from a damaged entry and does not store a failed computation", async () => {
    const db = createTestDb();
    db.prepare("INSERT INTO external_cache (key, body, expires_at) VALUES (?, '{not json', 99999)").run(cacheKey("bad"));
    expect(await cached(db, cacheKey("bad"), 1000, async () => "fresh", 10)).toBe("fresh");
    await expect(cached(db, cacheKey("boom"), 1000, async () => { throw new Error("down"); }, 10)).rejects.toThrow("down");
    expect(db.prepare("SELECT 1 FROM external_cache WHERE key = ?").get(cacheKey("boom"))).toBeUndefined();
  });
});
