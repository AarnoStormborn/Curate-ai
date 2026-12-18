import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  AddUrlResponse, Annotation, AnnotationList, AuthMe, JobStatus, LibraryList, ReaderInfo, Source, SourceList,
} from "@curate-ai/shared";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";

/**
 * The app parses every response with the schemas in @curate-ai/shared. These tests feed real backend
 * responses through those same schemas, so a change on either side that breaks the other fails here.
 */
describe("backend responses match the shared contract the app parses with", () => {
  async function setup() {
    const db = createTestDb();
    const embedder = new MockEmbedder();
    const config = testConfig();
    const app = buildApp({
      db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "contract-"))),
      search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
      ingest: createIngestService(db, embedder, config),
    });
    await app.ready();
    const headers = { cookie: signInCookie(db, "me@example.com") };
    const call = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: object) => app.inject({ method, url, payload, headers });
    return { db, call };
  }

  it("reader, library, progress and jobs", async () => {
    const { db, call } = await setup();
    db.prepare("INSERT INTO documents (id, title, url, source, source_type, content, metadata, published_at) VALUES ('p1','Attention','https://arxiv.org/abs/1706.03762','arXiv','arxiv','abstract','{\"authors\":[\"A\",\"B\"]}','2017-06-12')").run();
    db.prepare("INSERT INTO documents (id, title, url, source, source_type, content, metadata) VALUES ('t1','A blog post','https://b.example/p','b','manual','Readable article text','{}')").run();

    const pdf = ReaderInfo.parse((await call("GET", "/api/documents/p1/reader")).json());
    expect(pdf).toMatchObject({ mode: "pdf", pdfUrl: "https://arxiv.org/pdf/1706.03762", document: { title: "Attention", authors: ["A", "B"], year: 2017 } });
    const text = ReaderInfo.parse((await call("GET", "/api/documents/t1/reader")).json());
    expect(text).toMatchObject({ mode: "text", text: "Readable article text", status: "unread" });

    const beat = await call("POST", "/api/library/p1/progress", { eventId: "evt-contract-1", position: { page: 2, offset: 0.1 }, pagesRead: [1, 2], pageCount: 4, secondsDelta: 15 });
    expect(beat.json()).toMatchObject({ percent: 50, status: "reading" });
    expect(ReaderInfo.parse((await call("GET", "/api/documents/p1/reader")).json())).toMatchObject({ pagesRead: [1, 2], percent: 50, status: "reading", lastPosition: { page: 2, offset: 0.1 } });

    const list = LibraryList.parse((await call("GET", "/api/library?limit=60&sort=recent")).json());
    expect(list.items[0]).toMatchObject({ documentId: "p1", title: "Attention", status: "reading", percent: 50 });

    expect((await call("PUT", "/api/library/t1")).statusCode).toBe(201);
    expect((await call("PATCH", "/api/library/t1", { status: "finished" })).statusCode).toBe(200);
  });

  it("annotations are returned as the object itself, not wrapped", async () => {
    const { db, call } = await setup();
    db.prepare("INSERT INTO documents (id, title, url, source, source_type, content, metadata) VALUES ('p1','P',NULL,'s','manual','c','{}')").run();
    const made = await call("POST", "/api/annotations", { documentId: "p1", kind: "highlight", color: "green", bodyMd: "why", anchor: { type: "pdf", page: 2, quote: "q", prefix: "", suffix: "", rects: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }] } });
    expect(made.statusCode).toBe(201);
    const a = Annotation.parse(made.json());
    expect(a).toMatchObject({ kind: "highlight", color: "green", bodyMd: "why" });
    expect(Annotation.parse((await call("PATCH", `/api/annotations/${a.id}`, { bodyMd: "edited" })).json()).bodyMd).toBe("edited");
    // A note pinned to a page without a selection, exactly as the reader sends it.
    const pinned = await call("POST", "/api/annotations", { documentId: "p1", kind: "note", bodyMd: "n", anchor: { type: "pdf", page: 1, quote: "", rects: [] } });
    expect(pinned.statusCode).toBe(201);
    expect(AnnotationList.parse((await call("GET", "/api/documents/p1/annotations")).json()).annotations).toHaveLength(2);
  });

  it("sources, with the same shape the app sends", async () => {
    const { call } = await setup();
    const sent = { name: "Nature", homepageUrl: "https://nature.com", type: "journal", isPaid: true, accessVia: "institution", proxyPrefix: "https://proxy.uni.edu/login?url=", costAmount: 199, costCurrency: "USD", billingPeriod: "yearly", renewsOn: "2027-03-01", notes: "" };
    const made = await call("POST", "/api/sources", sent);
    expect(made.statusCode).toBe(201);
    const s = Source.parse(made.json());
    expect(s).toMatchObject({ name: "Nature", billingPeriod: "yearly", notes: "" });
    expect(Source.parse((await call("PATCH", `/api/sources/${s.id}`, { ...sent, costAmount: 249 })).json()).costAmount).toBe(249);
    const minimal = await call("POST", "/api/sources", { name: "Free blog", homepageUrl: null, type: "other", isPaid: false, accessVia: "personal", proxyPrefix: null, costAmount: null, costCurrency: null, billingPeriod: null, renewsOn: null, notes: "" });
    expect(minimal.statusCode).toBe(201);
    expect(SourceList.parse((await call("GET", "/api/sources")).json()).sources).toHaveLength(2);
  });

  it("add-by-URL and job polling", async () => {
    const { call } = await setup();
    const res = await call("POST", "/api/documents/url", { url: "http://127.0.0.1/x" });
    expect(res.statusCode).toBe(202);
    const { jobId } = AddUrlResponse.parse(res.json());
    let job = JobStatus.parse((await call("GET", `/api/jobs/${jobId}`)).json());
    for (let i = 0; i < 50 && (job.status === "queued" || job.status === "running"); i++) {
      await new Promise((r) => setTimeout(r, 20));
      job = JobStatus.parse((await call("GET", `/api/jobs/${jobId}`)).json());
    }
    expect(job.status).toBe("failed");
    expect(job.error).toBeTruthy();
  });

  it("who am I", async () => {
    const { call } = await setup();
    expect(AuthMe.parse((await call("GET", "/api/auth/me")).json()).user?.email).toBe("me@example.com");
  });
});
