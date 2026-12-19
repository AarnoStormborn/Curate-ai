import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { indexDocument } from "../src/retrieval/indexer.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createLocalFileStore } from "../src/storage/file-store.js";
import { backup } from "../src/services/backup.js";
import { privacyNotice } from "../src/legal/privacy.js";

const source = { name: "Nature", homepageUrl: "https://www.nature.com", type: "journal", isPaid: false, accessVia: "none" };

async function setup(contact = "") {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = { ...testConfig(), CONTACT_EMAIL: contact };
  const search = createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 });
  const app = buildApp({ db, embedder, config, logger: false, files: createLocalFileStore(mkdtempSync(join(tmpdir(), "cmp-"))), search, ingest: createIngestService(db, embedder, config) });
  await app.ready();
  const uid = (e: string) => (db.prepare("SELECT id FROM users WHERE email = ?").get(e) as { id: string }).id;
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
  const A = uid("alice@example.com");
  const doc = async (owner: string | null, title: string, content = title) =>
    (await indexDocument(db, embedder, { title, url: null, source: "t", sourceType: "manual", summary: null, content, tags: [], metadata: {}, publishedAt: null }, owner)).documentId;
  return { db, app, alice, bob, anon: as(), A, doc, search };
}

describe("editing a document", () => {
  it("renames it, and search and the keyword index follow", async () => {
    const { alice, A, doc, search } = await setup();
    const id = await doc(A, "Original zebra title", "plain body text about retrieval");
    expect((await search.search({ q: "zebra", limit: 5, mode: "bm25" }, A)).results.map((r) => r.documentId)).toContain(id);
    const r = await alice.patch(`/api/documents/${id}`, { title: "  Renamed giraffe title  " });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().document.title).toBe("Renamed giraffe title");
    expect((await search.search({ q: "zebra", limit: 5, mode: "bm25" }, A)).results).toHaveLength(0);
    const hit = await search.search({ q: "giraffe", limit: 5, mode: "bm25" }, A);
    expect(hit.results[0]?.title).toBe("Renamed giraffe title");
  });

  it("chooses and clears a source, only from your own", async () => {
    const { alice, bob, A, doc } = await setup();
    const id = await doc(A, "Paper");
    const s = (await alice.post("/api/sources", source)).json();
    const theirs = (await bob.post("/api/sources", { ...source, name: "Theirs" })).json();
    const set = await alice.patch(`/api/documents/${id}`, { sourceId: s.id });
    expect(set.json().document.source).toBe("Nature");
    expect((await alice.patch(`/api/documents/${id}`, { sourceId: theirs.id })).statusCode).toBe(404);
    expect((await alice.patch(`/api/documents/${id}`, { sourceId: null })).statusCode).toBe(200);
  });

  it("refuses other people's and public documents, and unknown fields", async () => {
    const { alice, bob, A, doc } = await setup();
    const mine = await doc(A, "Mine");
    const pub = await doc(null, "Public");
    expect((await bob.patch(`/api/documents/${mine}`, { title: "x" })).statusCode).toBe(404);
    expect((await alice.patch(`/api/documents/${pub}`, { title: "x" })).statusCode).toBe(404);
    for (const body of [{}, { title: "" }, { title: "x".repeat(301) }, { title: "ok", content: "forged" }, { owner_id: "x" }, { sourceId: 4 }]) {
      expect((await alice.patch(`/api/documents/${mine}`, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
  });

  it("needs a signed-in user", async () => {
    const { anon, doc, A } = await setup();
    expect((await anon.patch(`/api/documents/${await doc(A, "x")}`, { title: "y" })).statusCode).toBe(401);
  });
});

describe("search freshness", () => {
  it("never serves a deleted document from its cache", async () => {
    const { alice, A, doc, search } = await setup();
    const id = await doc(A, "Quokka research", "quokka quokka");
    expect((await search.search({ q: "quokka", limit: 5, mode: "bm25" }, A)).results.length).toBe(1);
    expect((await alice.del(`/api/documents/${id}`)).statusCode).toBe(204);
    expect((await search.search({ q: "quokka", limit: 5, mode: "bm25" }, A)).results).toHaveLength(0);
  });
});
describe("health", () => {
  it("answers ok when the database does", async () => {
    const { app } = await setup();
    const r = await app.inject({ method: "GET", url: "/api/health" });
    expect(r.json()).toEqual({ status: "ok", service: "curate-ai" });
  });
  it("answers 503 when it does not", async () => {
    const { app, db } = await setup();
    const spy = vi.spyOn(db, "prepare").mockImplementation(() => {
      throw new Error("database is gone");
    });
    const r = await app.inject({ method: "GET", url: "/api/health" });
    spy.mockRestore();
    expect(r.statusCode).toBe(503);
    expect(r.json().status).toBe("unavailable");
  });
});

describe("privacy notice", () => {
  it("is public, versioned and says what leaves the server", async () => {
    const { app } = await setup("privacy@example.org");
    const r = await app.inject({ method: "GET", url: "/api/privacy" });
    expect(r.statusCode).toBe(200);
    const { version, text } = r.json();
    expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(text).toMatch(/OpenAlex and arXiv/);
    expect(text).toContain("privacy@example.org");
    expect(privacyNotice("")).toMatch(/Ask whoever runs this service/);
  });
});

describe("backup", () => {
  it("copies a consistent database and the files, and keeps only the newest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bk-"));
    const dbPath = join(dir, "live.db");
    const live = new Database(dbPath);
    live.exec("CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (1),(2),(3);");
    const files = join(dir, "files");
    mkdirSync(join(files, "a"), { recursive: true });
    writeFileSync(join(files, "a", "x.pdf"), "pdf-bytes");
    const into = join(dir, "backups");
    const days = [1, 2, 3, 4].map((d) => new Date(Date.UTC(2026, 11, d, 3, 0, 0)));
    const results = [];
    for (const now of days) results.push(await backup(live, { into, filesDir: files, keep: 2, now }));
    expect(readdirSync(into).sort()).toEqual(["curate-backup-20261203-030000", "curate-backup-20261204-030000"]);
    expect(results[3]!.pruned).toHaveLength(1);
    const copy = new Database(join(into, "curate-backup-20261204-030000", "curate.db"), { readonly: true });
    expect(copy.prepare("SELECT COUNT(*) AS n FROM t").get()).toEqual({ n: 3 });
    expect(readFileSync(join(into, "curate-backup-20261204-030000", "files", "a", "x.pdf"), "utf8")).toBe("pdf-bytes");
    expect(existsSync(join(into, "curate-backup-20261204-030000", "MANIFEST.txt"))).toBe(true);
  });

  it("refuses a folder inside the files folder, and a repeat of the same second", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bk-"));
    const live = new Database(join(dir, "live.db"));
    const files = join(dir, "files");
    mkdirSync(files);
    await expect(backup(live, { into: join(files, "b"), filesDir: files, keep: 3 })).rejects.toThrow(/outside the files folder/);
    const now = new Date(Date.UTC(2026, 0, 1));
    await backup(live, { into: join(dir, "b"), filesDir: files, keep: 3, now });
    await expect(backup(live, { into: join(dir, "b"), filesDir: files, keep: 3, now })).rejects.toThrow(/already exists/);
    expect(readdirSync(join(dir, "b"))).toHaveLength(1);
  });
});
