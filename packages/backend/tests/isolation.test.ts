import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { authSchemaSql, openDb, schemaSql } from "../src/db/client.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { deleteUser } from "../src/auth/users.js";
import { indexDocuments } from "../src/retrieval/indexer.js";
import type { Config } from "../src/config.js";

const mine = (title: string, url: string, content: string) => ({
  title, url, source: "me", sourceType: "manual", content, tags: [], metadata: {},
});

async function setup(overrides: Partial<Config> = {}) {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig({ ADMIN_EMAILS: "admin@example.com", ...overrides });
  const app = buildApp({
    db, embedder, config, logger: false,
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const alice = signInCookie(db, "alice@example.com");
  const bob = signInCookie(db, "bob@example.com");
  const admin = signInCookie(db, "admin@example.com");
  const as = (cookie?: string) => (opts: { method: "GET" | "POST" | "DELETE"; url: string; payload?: object }) =>
    app.inject({ ...opts, headers: cookie ? { cookie } : {} });
  return { app, db, as, alice: as(alice), bob: as(bob), admin: as(admin), anon: as() };
}

type Client = Awaited<ReturnType<typeof setup>>["alice"];
const add = async (c: Client, title: string, url: string, content: string) =>
  (await c({ method: "POST", url: "/api/documents", payload: mine(title, url, content) })).json().documentId as string;
const titles = async (c: Client, q: string, mode = "hybrid") =>
  ((await c({ method: "GET", url: `/api/search?q=${encodeURIComponent(q)}&mode=${mode}` })).json().results as Array<{ title: string }>).map((r) => r.title);

const SECRET = "zebrafish quantum lattice notes";

describe("two users, no leakage", () => {
  it("search never returns another user's documents, in any retrieval mode", async () => {
    const { alice, bob, anon, admin } = await setup();
    await add(alice, "Alice private zebrafish", "https://a.example/1", SECRET);
    for (const mode of ["hybrid", "bm25", "vector"]) {
      expect(await titles(alice, "zebrafish quantum lattice", mode)).toContain("Alice private zebrafish");
      expect(await titles(bob, "zebrafish quantum lattice", mode)).not.toContain("Alice private zebrafish");
      expect(await titles(anon, "zebrafish quantum lattice", mode)).not.toContain("Alice private zebrafish");
      expect(await titles(admin, "zebrafish quantum lattice", mode)).not.toContain("Alice private zebrafish");
    }
  });

  it("vector search finds the viewer's own documents even when many others are closer", async () => {
    const { alice, db } = await setup();
    // Bob owns a lot of documents on the same topic; they must not crowd out Alice's results.
    const bobId = (db.prepare("SELECT id FROM users WHERE email = 'bob@example.com'").get() as { id: string }).id;
    await indexDocuments(
      db, new MockEmbedder(),
      Array.from({ length: 40 }, (_, i) => mine(`Bob ${i}`, `https://b.example/${i}`, "zebrafish quantum lattice notes " + i)) as never,
      bobId,
    );
    await add(alice, "Alice only", "https://a.example/only", "zebrafish quantum lattice notes alice");
    const found = await titles(alice, "zebrafish quantum lattice notes", "vector");
    expect(found).toContain("Alice only");
    expect(found.some((t) => t.startsWith("Bob"))).toBe(false);
  });

  it("list and detail: someone else's document is a 404, not a 403", async () => {
    const { alice, bob, anon } = await setup();
    const id = await add(alice, "Alice doc", "https://a.example/2", SECRET);
    const list = async (c: Client) => (await c({ method: "GET", url: "/api/documents" })).json().documents.map((d: { id: string }) => d.id);
    expect(await list(alice)).toContain(id);
    expect(await list(bob)).not.toContain(id);
    expect(await list(anon)).not.toContain(id);
    expect((await alice({ method: "GET", url: `/api/documents/${id}` })).statusCode).toBe(200);
    expect((await bob({ method: "GET", url: `/api/documents/${id}` })).statusCode).toBe(404);
    expect((await anon({ method: "GET", url: `/api/documents/${id}` })).statusCode).toBe(404);
  });

  it("delete: only the owner can, and others get 404", async () => {
    const { alice, bob, admin } = await setup();
    const id = await add(alice, "Alice doc", "https://a.example/3", SECRET);
    expect((await bob({ method: "DELETE", url: `/api/documents/${id}` })).statusCode).toBe(404);
    expect((await admin({ method: "DELETE", url: `/api/documents/${id}` })).statusCode).toBe(404);
    expect((await alice({ method: "GET", url: `/api/documents/${id}` })).statusCode).toBe(200);
    expect((await alice({ method: "DELETE", url: `/api/documents/${id}` })).statusCode).toBe(204);
    expect(await titles(alice, "zebrafish quantum lattice")).toEqual([]);
  });

  it("the same URL can be added by two users without a collision or a hint", async () => {
    const { alice, bob } = await setup();
    const url = "https://shared.example/paper";
    const a = await alice({ method: "POST", url: "/api/documents", payload: mine("Paper", url, "content one two three") });
    const b = await bob({ method: "POST", url: "/api/documents", payload: mine("Paper", url, "content one two three") });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().documentId).not.toBe(b.json().documentId);
    const again = await alice({ method: "POST", url: "/api/documents", payload: mine("Paper", url, "content one two three") });
    expect(again.statusCode).toBe(409);
    expect(again.json().documentId).toBe(a.json().documentId);
  });

  it("what a user adds is private even if it claims to be arXiv", async () => {
    const { alice, anon, db } = await setup();
    const id = (await alice({
      method: "POST", url: "/api/documents",
      payload: { ...mine("Fake arXiv", "https://x.example/1", SECRET), sourceType: "arxiv" },
    })).json().documentId as string;
    expect(db.prepare("SELECT owner_id, source_type FROM documents WHERE id = ?").get(id)).toMatchObject({ source_type: "manual" });
    expect(await titles(anon, "zebrafish")).toEqual([]);
  });

  it("stats describe the public corpus only", async () => {
    const { alice, anon } = await setup();
    const before = (await anon({ method: "GET", url: "/api/stats" })).json();
    await add(alice, "Alice doc", "https://a.example/4", SECRET);
    const after = (await anon({ method: "GET", url: "/api/stats" })).json();
    expect(after.documents).toBe(before.documents);
    expect(after.chunks).toBe(before.chunks);
  });

  it("public documents are visible to everyone and only admins can delete them", async () => {
    const { alice, anon, admin } = await setup();
    await admin({ method: "POST", url: "/api/ingest", payload: { mode: "seed" } });
    const docs = (await anon({ method: "GET", url: "/api/documents?limit=1" })).json().documents as Array<{ id: string }>;
    expect(docs).toHaveLength(1);
    expect((await alice({ method: "DELETE", url: `/api/documents/${docs[0]!.id}` })).statusCode).toBe(403);
    expect((await admin({ method: "DELETE", url: `/api/documents/${docs[0]!.id}` })).statusCode).toBe(204);
  });

  it("enforces the per-user document limit", async () => {
    const { alice } = await setup({ MAX_DOCS_PER_USER: 2 });
    await add(alice, "one", "https://a.example/l1", "some words here");
    await add(alice, "two", "https://a.example/l2", "some more words");
    const third = await alice({ method: "POST", url: "/api/documents", payload: mine("three", "https://a.example/l3", "yet more words") });
    expect(third.statusCode).toBe(429);
  });

  it("anonymous callers cannot add documents", async () => {
    const { anon } = await setup();
    expect((await anon({ method: "POST", url: "/api/documents", payload: mine("x", "https://x.example", "words words") })).statusCode).toBe(401);
  });
});

describe("account deletion", () => {
  it("removes the user's documents from every index", async () => {
    const { alice, db } = await setup();
    await add(alice, "Alice doc", "https://a.example/5", SECRET);
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    expect(count("SELECT COUNT(*) AS n FROM documents WHERE owner_id IS NOT NULL")).toBe(1);
    expect((await alice({ method: "DELETE", url: "/api/me" })).statusCode).toBe(204);
    expect(count("SELECT COUNT(*) AS n FROM documents")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM document_chunks")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM chunks_vec")).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM documents_fts")).toBe(0);
  });

  it("leaves other users and the public corpus alone", async () => {
    const { alice, bob, admin, db } = await setup();
    await admin({ method: "POST", url: "/api/ingest", payload: { mode: "seed" } });
    await add(bob, "Bob doc", "https://b.example/6", SECRET);
    await add(alice, "Alice doc", "https://a.example/6", SECRET);
    const before = (db.prepare("SELECT COUNT(*) AS n FROM documents WHERE owner_id IS NULL").get() as { n: number }).n;
    const user = db.prepare("SELECT id FROM users WHERE email = 'alice@example.com'").get() as { id: string };
    deleteUser(db, user.id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM documents WHERE owner_id IS NULL").get() as { n: number }).n).toBe(before);
    const found = await titles(bob, "zebrafish quantum lattice");
    expect(found).toContain("Bob doc");
    expect(found).not.toContain("Alice doc");
  });

  it("export includes the user's documents but nobody else's", async () => {
    const { alice, bob } = await setup();
    await add(alice, "Alice doc", "https://a.example/7", SECRET);
    await add(bob, "Bob doc", "https://b.example/7", SECRET);
    const exp = (await alice({ method: "GET", url: "/api/me/export" })).json();
    expect(exp.documents.map((d: { title: string }) => d.title)).toEqual(["Alice doc"]);
  });
});

describe("migration 3 on an existing database", () => {
  it("keeps documents, search and vectors, and makes them public", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "curate-mig-")), "old.db");
    // Build a database exactly as it was before ownership existed (migrations 1 and 2).
    const old = new Database(path);
    old.pragma("foreign_keys = ON");
    sqliteVec.load(old);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))");
    old.exec(schemaSql(384));
    old.exec(authSchemaSql());
    old.prepare("INSERT INTO schema_migrations (version) VALUES (1), (2)").run();
    const embedder = new MockEmbedder();
    const [vec] = await embedder.embed(["zebrafish quantum lattice"]);
    old.prepare("INSERT INTO documents (id, title, url, source, source_type, content) VALUES ('d1','Old doc','https://old.example','s','seed','zebrafish quantum lattice')").run();
    const rowid = (old.prepare("SELECT rowid FROM documents WHERE id='d1'").get() as { rowid: number }).rowid;
    old.prepare("INSERT INTO document_chunks (id, document_id, chunk_index, content) VALUES (7,'d1',0,'zebrafish quantum lattice')").run();
    old.prepare("INSERT INTO chunks_vec (rowid, embedding) VALUES (?, ?)").run(7n, vec);
    old.prepare("INSERT INTO documents_fts (rowid, title, content, tags) VALUES (?, 'Old doc', 'zebrafish quantum lattice', '')").run(rowid);
    old.close();

    const db = openDb(path, 384);
    expect((db.prepare("SELECT owner_id FROM documents WHERE id='d1'").get() as { owner_id: string | null }).owner_id).toBeNull();
    expect((db.prepare("SELECT COUNT(*) AS n FROM document_chunks").get() as { n: number }).n).toBe(1);
    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);

    const config = testConfig();
    const search = createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 });
    for (const mode of ["bm25", "vector"] as const) {
      const r = await search.search({ q: "zebrafish quantum lattice", mode }, null);
      expect(r.results.map((x) => x.title), mode).toEqual(["Old doc"]);
    }
    // Old rows still work with the new unique index.
    expect(() =>
      db.prepare("INSERT INTO documents (id, title, url, source, source_type, content) VALUES ('d2','Dup','https://old.example','s','seed','x')").run(),
    ).toThrow(/UNIQUE/);
    void config;
    db.close();
  });
});

describe("rate limits", () => {
  it("throttles sign-in endpoints per client", async () => {
    const { app } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) statuses.push((await app.inject({ method: "GET", url: "/api/auth/google" })).statusCode);
    expect(statuses.slice(0, 20).every((s) => s === 302)).toBe(true);
    expect(statuses.slice(20).every((s) => s === 429)).toBe(true);
    const limited = await app.inject({ method: "GET", url: "/api/auth/google" });
    expect(limited.json().error).toBe("rate_limited");
    // Limits are per client, and unrelated routes are not affected.
    const other = await app.inject({ method: "GET", url: "/api/auth/google", remoteAddress: "10.9.9.9" });
    expect(other.statusCode).toBe(302);
    expect((await app.inject({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
  });
});
