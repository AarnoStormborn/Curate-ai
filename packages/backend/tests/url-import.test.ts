import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { canonicalizeUrl, parseDoi } from "../src/services/url-import.js";
import { createJobRunner } from "../src/services/jobs.js";
import { extractPage } from "../src/ingestion/extract.js";
import { parseArxivId } from "../src/ingestion/arxiv-lookup.js";
import { SafeFetchError, type SafeFetch, type SafeFetchResult } from "../src/net/safe-fetch.js";
import type { Config } from "../src/config.js";

const PARAS = [
  "Late interaction retrieval keeps token level representations so that matching stays precise while remaining fast enough for production search.",
  "The method encodes queries and documents independently, then scores every query token against its best matching document token and sums the results.",
  "Experiments on passage ranking benchmarks show consistent gains over single vector baselines, especially for rare terms and longer questions.",
  "An index of compressed token embeddings reduces storage considerably, which makes the approach practical for collections of millions of passages.",
];
const page = (title: string, paras = PARAS) =>
  `<html><head><title>${title}</title><meta property="article:published_time" content="2024-03-05T10:00:00Z"></head>
   <body><nav>Home About Login</nav><article><h1>${title}</h1>${paras.map((p) => `<p>${p}</p>`).join("")}</article>
   <script>alert('x')</script><footer>cookies</footer></body></html>`;

const ok = (url: string, body: string, contentType = "text/html"): SafeFetchResult => ({
  url, status: 200, contentType, body: Buffer.from(body),
});
const ATOM = (title: string, summary: string) => `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
  <entry><id>http://arxiv.org/abs/1706.03762v7</id><title>${title}</title><summary>${summary}</summary>
  <published>2017-06-12T17:57:34Z</published><author><name>Ashish Vaswani</name></author><author><name>Noam Shazeer</name></author>
  <category term="cs.CL"/><category term="cs.LG"/></entry></feed>`;

type Responder = (url: string) => SafeFetchResult | Error;
async function setup(responder: Responder, overrides: Partial<Config> = {}) {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig(overrides);
  const calls: string[] = [];
  const safeFetch: SafeFetch = async (url) => {
    calls.push(url);
    const r = responder(url);
    if (r instanceof Error) throw r;
    return r;
  };
  const app = buildApp({
    db, embedder, config, logger: false, safeFetch, arxivIntervalMs: 0,
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const cookie = signInCookie(db, "alice@example.com");
  const other = signInCookie(db, "bob@example.com");
  const call = (c: string) => (method: "GET" | "POST" | "DELETE" | "PATCH", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { cookie: c } });
  const alice = call(cookie);
  const bob = call(other);
  const run = async (who: typeof alice, url: string, title?: string) => {
    const res = await who("POST", "/api/documents/url", { url, ...(title ? { title } : {}) });
    expect(res.statusCode, res.body).toBe(202);
    const jobId = res.json().jobId as string;
    for (let i = 0; i < 400; i++) {
      const job = (await who("GET", `/api/jobs/${jobId}`)).json().job;
      if (job.status === "succeeded" || job.status === "failed") return job as { status: string; result: Record<string, string> | null; error: string | null };
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("job did not finish");
  };
  return { app, db, calls, alice, bob, run, anon: (m: "GET" | "POST", u: string, p?: object) => app.inject({ method: m, url: u, payload: p }) };
}

describe("pure helpers", () => {
  it("recognises arXiv links in every common form", () => {
    for (const u of [
      "https://arxiv.org/abs/1706.03762", "https://arxiv.org/abs/1706.03762v5", "https://arxiv.org/pdf/1706.03762.pdf",
      "http://www.arxiv.org/abs/1706.03762?context=cs", "arXiv:1706.03762", "https://arxiv.org/abs/1706.03762#x",
    ]) expect(parseArxivId(u), u).toBe("1706.03762");
    expect(parseArxivId("https://arxiv.org/abs/hep-th/9901001v2")).toBe("hep-th/9901001");
    expect(parseArxivId("https://arxiv.org.evil.com/abs/1706.03762")).toBeNull();
    expect(parseArxivId("https://example.com/arxiv.org/abs/1706.03762")).toBeNull();
    expect(parseArxivId("https://arxiv.org/list/cs.CL/recent")).toBeNull();
  });
  it("recognises DOIs", () => {
    expect(parseDoi("https://doi.org/10.1145/3292500.3330701")).toBe("10.1145/3292500.3330701");
    expect(parseDoi("doi:10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(parseDoi("10.1038/nature14539")).toBe("10.1038/nature14539");
    expect(parseDoi("https://example.com/10.1038/x")).toBeNull();
  });
  it("canonicalises URLs", () => {
    expect(canonicalizeUrl("HTTPS://Example.COM/a/b/?utm_source=x&id=7&fbclid=z#frag")).toBe("https://example.com/a/b?id=7");
    expect(canonicalizeUrl("https://example.com/")).toBe("https://example.com/");
  });
  it("extracts readable text, not navigation or scripts", () => {
    const p = extractPage(page("Late interaction"));
    expect(p.title).toBe("Late interaction");
    expect(p.text).toContain("Late interaction retrieval keeps token level");
    expect(p.text).not.toMatch(/alert|Login|cookies/);
    expect(p.publishedAt).toBe("2024-03-05T10:00:00.000Z");
  });
  it("returns no text for a script-only page", () => {
    expect(extractPage("<html><head><title>App</title></head><body><div id='root'></div><script>x()</script></body></html>").text).toBe("");
  });
});

describe("POST /api/documents/url", () => {
  it("imports a web page: private, searchable, text only", async () => {
    const t = await setup((u) => ok(u, page("Late interaction retrieval")));
    const job = await t.run(t.alice, "https://blog.example.com/late-interaction?utm_source=tw");
    expect(job.status).toBe("succeeded");
    expect(job.result).toMatchObject({ status: "indexed", title: "Late interaction retrieval" });
    const doc = (await t.alice("GET", `/api/documents/${job.result!.documentId}`)).json();
    expect(doc.document.url).toBe("https://blog.example.com/late-interaction");
    expect(doc.document.source).toBe("blog.example.com");
    expect(doc.document.content).not.toContain("<");
    expect(doc.chunks.length).toBeGreaterThan(0);
    const found = (await t.alice("GET", "/api/search?q=token+level+representations&mode=bm25")).json().results;
    expect(found.map((r: { title: string }) => r.title)).toContain("Late interaction retrieval");
    expect((await t.bob("GET", "/api/search?q=token+level+representations&mode=bm25")).json().results).toEqual([]);
    expect((await t.bob("GET", `/api/documents/${job.result!.documentId}`)).statusCode).toBe(404);
  });

  it("does not store HTML, scripts or the fetched page's markup", async () => {
    const t = await setup((u) => ok(u, page("T <script>bad()</script>")));
    const job = await t.run(t.alice, "https://blog.example.com/x");
    const row = t.db.prepare("SELECT content, title FROM documents WHERE id = ?").get(job.result!.documentId) as { content: string; title: string };
    expect(row.content).not.toMatch(/<\w+|script/);
  });

  it("resolves arXiv links through the API without fetching the PDF", async () => {
    const t = await setup((u) => {
      if (u.startsWith("https://export.arxiv.org/api/query")) return ok(u, ATOM("Attention Is All You Need", "The dominant sequence transduction models are based on complex recurrent networks."), "application/atom+xml");
      return new Error("unexpected fetch " + u);
    });
    const job = await t.run(t.alice, "https://arxiv.org/pdf/1706.03762v7.pdf");
    expect(job.result).toMatchObject({ status: "indexed", title: "Attention Is All You Need" });
    const row = t.db.prepare("SELECT url, source, metadata, tags FROM documents WHERE id = ?").get(job.result!.documentId) as { url: string; source: string; metadata: string; tags: string };
    expect(row.url).toBe("https://arxiv.org/abs/1706.03762");
    expect(row.source).toBe("arXiv");
    expect(JSON.parse(row.metadata)).toMatchObject({ arxivId: "1706.03762", authors: ["Ashish Vaswani", "Noam Shazeer"], pdfUrl: "https://arxiv.org/pdf/1706.03762" });
    expect(JSON.parse(row.tags)).toEqual(["cs.CL", "cs.LG"]);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toContain("export.arxiv.org");
  });

  it("saves a link-only item when arXiv does not know the paper or is down", async () => {
    const unknown = await setup((u) => ok(u, ATOM("Error", "incorrect id format")));
    const a = await unknown.run(unknown.alice, "arXiv:1706.03762");
    expect(a.result).toMatchObject({ status: "link_only", reason: "arxiv_lookup_failed", title: "arXiv:1706.03762" });
    const down = await setup(() => new SafeFetchError("timeout", "The site took too long to respond."));
    const b = await down.run(down.alice, "https://arxiv.org/abs/1706.03762", "My attention paper");
    expect(b.result).toMatchObject({ status: "link_only", title: "My attention paper" });
  });

  it("serialises arXiv lookups", async () => {
    const times: number[] = [];
    const t = await setup((u) => { times.push(Date.now()); return ok(u, ATOM("P", "abstract text")); });
    // Use a real gap for this check only.
    const t2 = await (async () => {
      const db = createTestDb(); const embedder = new MockEmbedder(); const config = testConfig();
      const stamps: number[] = [];
      const app = buildApp({
        db, embedder, config, logger: false, arxivIntervalMs: 120,
        safeFetch: async (u) => { stamps.push(Date.now()); return ok(u, ATOM("P", "abstract text"), "application/atom+xml"); },
        search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
        ingest: createIngestService(db, embedder, config),
      });
      await app.ready();
      return { app, db, stamps, cookie: signInCookie(db, "a@example.com") };
    })();
    for (const id of ["1706.00001", "1706.00002", "1706.00003"]) {
      await t2.app.inject({ method: "POST", url: "/api/documents/url", payload: { url: `arXiv:${id}` }, headers: { cookie: t2.cookie } });
    }
    for (let i = 0; i < 200 && t2.stamps.length < 3; i++) await new Promise((r) => setTimeout(r, 10));
    expect(t2.stamps).toHaveLength(3);
    expect(t2.stamps[1]! - t2.stamps[0]!).toBeGreaterThanOrEqual(100);
    expect(t2.stamps[2]! - t2.stamps[1]!).toBeGreaterThanOrEqual(100);
    void t; void times;
  });

  it("saves a link when the page has no readable text (script-only app)", async () => {
    const t = await setup((u) => ok(u, "<html><head><title>Journal App</title></head><body><div id=root></div><script src=x></script></body></html>"));
    const job = await t.run(t.alice, "https://app.example.com/paper/42");
    expect(job.result).toMatchObject({ status: "link_only", reason: "no_text", title: "Journal App" });
    const found = (await t.alice("GET", "/api/search?q=Journal+App&mode=bm25")).json().results;
    expect(found).toHaveLength(1);
  });

  it("saves a link when the site is paywalled or blocks bots (401/402/403/429)", async () => {
    for (const status of [401, 402, 403, 429]) {
      const t = await setup(() => new SafeFetchError("http_status", "blocked", status));
      const job = await t.run(t.alice, "https://journal.example.org/articles/abc", "Paywalled article");
      expect(job.result, String(status)).toMatchObject({ status: "link_only", reason: "blocked", title: "Paywalled article" });
    }
  });

  it("saves a PDF link as a link, without downloading the file", async () => {
    const t = await setup(() => new SafeFetchError("bad_content_type", "not html", undefined, "application/pdf"));
    const job = await t.run(t.alice, "https://files.example.org/paper.pdf");
    expect(job.result).toMatchObject({ status: "link_only", reason: "pdf" });
    const row = t.db.prepare("SELECT metadata FROM documents WHERE id = ?").get(job.result!.documentId) as { metadata: string };
    expect(JSON.parse(row.metadata)).toMatchObject({ pdfUrl: "https://files.example.org/paper.pdf", linkOnly: true });
  });

  it("fails, and saves nothing, for addresses that are not allowed", async () => {
    const t = await setup(() => new SafeFetchError("blocked_address", "That address is not allowed."));
    const job = await t.run(t.alice, "http://169.254.169.254/latest/meta-data/");
    expect(job).toMatchObject({ status: "failed", error: "That address is not allowed." });
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n).toBe(0);
  });

  it.each([
    ["not found", new SafeFetchError("http_status", "The site answered with status 404.", 404)],
    ["timeout", new SafeFetchError("timeout", "The site took too long to respond.")],
    ["unreachable", new SafeFetchError("network", "We could not reach that site.")],
  ])("fails with a clear message when the site is %s", async (_n, err) => {
    const t = await setup(() => err);
    const job = await t.run(t.alice, "https://gone.example.com/x");
    expect(job.status).toBe("failed");
    expect(job.error).toBe(err.message);
  });

  it("never leaks internal errors to the user", async () => {
    const t = await setup(() => { throw new Error("SQLITE_CORRUPT at /var/lib/secret/path 10.0.0.5"); });
    const job = await t.run(t.alice, "https://example.com/x");
    expect(job.status).toBe("failed");
    expect(job.error).toBe("We could not import that link.");
    expect(job.error).not.toMatch(/SQLITE|secret|10\.0\.0\.5|\/var/);
  });

  it("returns the existing document for a duplicate (even via tracking params or the arXiv pdf link)", async () => {
    const t = await setup((u) => (u.includes("arxiv") ? ok(u, ATOM("P", "abstract text here"), "application/atom+xml") : ok(u, page("Late interaction"))));
    const first = await t.run(t.alice, "https://blog.example.com/post");
    const again = await t.run(t.alice, "https://BLOG.example.com/post/?utm_campaign=z#top");
    expect(again.result).toMatchObject({ status: "duplicate", documentId: first.result!.documentId });
    const a1 = await t.run(t.alice, "https://arxiv.org/abs/1706.03762");
    const a2 = await t.run(t.alice, "https://arxiv.org/pdf/1706.03762v3.pdf");
    expect(a2.result).toMatchObject({ status: "duplicate", documentId: a1.result!.documentId });
    expect(t.calls.filter((u) => u.includes("blog.example.com"))).toHaveLength(1);
  });

  it("lets two users import the same page independently", async () => {
    const t = await setup((u) => ok(u, page("Shared page")));
    const a = await t.run(t.alice, "https://blog.example.com/shared");
    const b = await t.run(t.bob, "https://blog.example.com/shared");
    expect(b.result!.status).toBe("indexed");
    expect(a.result!.documentId).not.toBe(b.result!.documentId);
  });

  it("tags the import with the user's own matching source", async () => {
    const t = await setup((u) => ok(u, page("Paid article")));
    const src = (await t.alice("POST", "/api/sources", { name: "Journal of Examples", homepageUrl: "https://www.example.org", isPaid: true })).json().source;
    const job = await t.run(t.alice, "https://articles.example.org/x/1");
    const row = t.db.prepare("SELECT source, source_id FROM documents WHERE id = ?").get(job.result!.documentId) as { source: string; source_id: string };
    expect(row).toEqual({ source: "Journal of Examples", source_id: src.id });
    // Bob has no such source, so his copy is not tagged.
    const bobJob = await t.run(t.bob, "https://articles.example.org/x/1");
    const bobRow = t.db.prepare("SELECT source_id FROM documents WHERE id = ?").get(bobJob.result!.documentId) as { source_id: string | null };
    expect(bobRow.source_id).toBeNull();
    // Deleting the source keeps the document.
    await t.alice("DELETE", `/api/sources/${src.id}`);
    expect((t.db.prepare("SELECT source_id FROM documents WHERE id = ?").get(job.result!.documentId) as { source_id: string | null }).source_id).toBeNull();
  });

  it("respects the per-user document limit", async () => {
    const t = await setup((u) => ok(u, page("One")), { MAX_DOCS_PER_USER: 1 });
    await t.run(t.alice, "https://blog.example.com/1");
    const job = await t.run(t.alice, "https://blog.example.com/2");
    expect(job).toMatchObject({ status: "failed", error: "You have reached the limit of 1 documents." });
  });

  it("validates the request and requires sign-in", async () => {
    const t = await setup((u) => ok(u, page("x")));
    expect((await t.anon("POST", "/api/documents/url", { url: "https://example.com" })).statusCode).toBe(401);
    expect((await t.alice("POST", "/api/documents/url", {})).statusCode).toBe(400);
    expect((await t.alice("POST", "/api/documents/url", { url: "https://example.com", extra: 1 })).statusCode).toBe(400);
    expect((await t.alice("POST", "/api/documents/url", { url: "x".repeat(3000) })).statusCode).toBe(400);
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "ftp://example.com/x", "https://user:pw@example.com/", "http://localhost/admin", "https://example.com:8443/"]) {
      const bad = await t.run(t.alice, url);
      expect(bad.status, url).toBe("failed");
      expect(bad.error, url).toBeTruthy();
    }
    expect(t.calls).toEqual([]);
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM documents").get() as { n: number }).n).toBe(0);
  });

  it("limits how many imports one user can have running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const t = await setup(() => { throw new Error("unused"); });
    const db = t.db;
    const jobs = createJobRunner(db, { "import-url": async () => { await gate; return {}; } }, { log: () => undefined });
    const app = buildApp({
      db, embedder: new MockEmbedder(), config: testConfig(), logger: false, jobs,
      search: createSearchService(db, new MockEmbedder(), { rerankTopN: 10, expansionsPerQuery: 3 }),
      ingest: createIngestService(db, new MockEmbedder(), testConfig()),
    });
    await app.ready();
    const cookie = signInCookie(db, "alice@example.com");
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await app.inject({ method: "POST", url: "/api/documents/url", payload: { url: `https://e.example.com/${i}` }, headers: { cookie } })).statusCode);
    expect(codes).toEqual([202, 202, 202, 202, 202, 429, 429]);
    release();
    await jobs.idle();
  });
});

describe("jobs", () => {
  it("are private to the user who started them", async () => {
    const t = await setup((u) => ok(u, page("Mine")));
    const id = (await t.alice("POST", "/api/documents/url", { url: "https://blog.example.com/mine" })).json().jobId;
    expect((await t.bob("GET", `/api/jobs/${id}`)).statusCode).toBe(404);
    expect((await t.anon("GET", `/api/jobs/${id}`)).statusCode).toBe(401);
    expect((await t.alice("GET", `/api/jobs/${id}`)).statusCode).toBe(200);
  });

  it("resume after a restart: a job left running goes back to the queue", async () => {
    const db = createTestDb();
    const user = signInCookie(db, "a@example.com");
    expect(user).toBeTruthy();
    const uid = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    db.prepare("INSERT INTO jobs (id, user_id, type, payload, status) VALUES ('j1', ?, 'echo', '{\"n\":1}', 'running')").run(uid);
    const seen: unknown[] = [];
    const runner = createJobRunner(db, { echo: async (p) => { seen.push(p); return { done: true }; } }, { log: () => undefined });
    await runner.idle();
    expect(seen).toEqual([{ n: 1 }]);
    expect(runner.get("j1", uid)).toMatchObject({ status: "succeeded", result: { done: true } });
    await runner.close();
  });

  it("a handler that throws an unexpected error reports only a generic message", async () => {
    const db = createTestDb();
    signInCookie(db, "a@example.com");
    const uid = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    const logged: string[] = [];
    const runner = createJobRunner(db, { boom: async () => { throw new Error("SQLITE_CORRUPT /var/secret 10.0.0.5"); } }, { log: (m) => logged.push(m) });
    const id = runner.enqueue("boom", uid, {});
    await runner.idle();
    expect(runner.get(id, uid)).toMatchObject({ status: "failed", error: "Something went wrong. Please try again." });
    expect(logged).toHaveLength(1);
  });

  it("an unknown job type fails cleanly", async () => {
    const db = createTestDb();
    signInCookie(db, "a@example.com");
    const uid = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    const runner = createJobRunner(db, {}, { log: () => undefined });
    const id = runner.enqueue("nope", uid, {});
    await runner.idle();
    expect(runner.get(id, uid)).toMatchObject({ status: "failed", error: "This kind of job is not supported." });
  });

  it("respect the concurrency limit", async () => {
    const db = createTestDb();
    signInCookie(db, "a@example.com");
    const uid = (db.prepare("SELECT id FROM users").get() as { id: string }).id;
    let running = 0, peak = 0;
    const runner = createJobRunner(db, { work: async () => { peak = Math.max(peak, ++running); await new Promise((r) => setTimeout(r, 20)); running--; return null; } }, { concurrency: 2, log: () => undefined });
    for (let i = 0; i < 6; i++) runner.enqueue("work", uid, {});
    await runner.idle();
    expect(peak).toBe(2);
  });

  it("are deleted with the account", async () => {
    const t = await setup((u) => ok(u, page("x")));
    await t.run(t.alice, "https://blog.example.com/gone");
    await t.alice("DELETE", "/api/me");
    expect((t.db.prepare("SELECT COUNT(*) AS n FROM jobs").get() as { n: number }).n).toBe(0);
  });
});
