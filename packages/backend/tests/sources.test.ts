import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";

async function setup() {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig();
  const app = buildApp({
    db, embedder, config, logger: false,
    search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
    ingest: createIngestService(db, embedder, config),
  });
  await app.ready();
  const as = (cookie?: string) => (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
  return { db, alice: as(signInCookie(db, "alice@example.com")), bob: as(signInCookie(db, "bob@example.com")), anon: as() };
}

const valid = { name: "Nature", homepageUrl: "https://www.nature.com", type: "journal", isPaid: true, accessVia: "institution",
  proxyPrefix: "https://login.proxy.uni.edu/login?url=", costAmount: 199, costCurrency: "USD", billingPeriod: "yearly", renewsOn: "2027-01-15", notes: "Via the university library" };

describe("sources", () => {
  it("create, read, update, list and delete", async () => {
    const { alice } = await setup();
    const created = await alice("POST", "/api/sources", valid);
    expect(created.statusCode).toBe(201);
    const s = created.json().source;
    expect(s).toMatchObject({ name: "Nature", isPaid: true, accessVia: "institution", costAmount: 199, renewsOn: "2027-01-15" });
    expect((await alice("GET", `/api/sources/${s.id}`)).json().source.name).toBe("Nature");
    const patched = await alice("PATCH", `/api/sources/${s.id}`, { costAmount: 249, notes: null });
    expect(patched.json().source).toMatchObject({ costAmount: 249, notes: null, name: "Nature" });
    expect((await alice("GET", "/api/sources")).json().sources).toHaveLength(1);
    expect((await alice("DELETE", `/api/sources/${s.id}`)).statusCode).toBe(204);
    expect((await alice("GET", `/api/sources/${s.id}`)).statusCode).toBe(404);
  });

  it("applies defaults for a minimal source", async () => {
    const { alice } = await setup();
    const s = (await alice("POST", "/api/sources", { name: "My newsletter" })).json().source;
    expect(s).toMatchObject({ type: "other", isPaid: false, accessVia: "none", homepageUrl: null, costAmount: null });
  });

  it("are private: another user's source is a 404 for read, update and delete", async () => {
    const { alice, bob } = await setup();
    const id = (await alice("POST", "/api/sources", valid)).json().source.id;
    expect((await bob("GET", `/api/sources/${id}`)).statusCode).toBe(404);
    expect((await bob("PATCH", `/api/sources/${id}`, { name: "Hacked" })).statusCode).toBe(404);
    expect((await bob("DELETE", `/api/sources/${id}`)).statusCode).toBe(404);
    expect((await bob("GET", "/api/sources")).json().sources).toEqual([]);
    expect((await alice("GET", `/api/sources/${id}`)).json().source.name).toBe("Nature");
  });

  it("requires sign-in", async () => {
    const { anon } = await setup();
    expect((await anon("GET", "/api/sources")).statusCode).toBe(401);
    expect((await anon("POST", "/api/sources", valid)).statusCode).toBe(401);
  });

  it("never accepts credentials: unknown fields are rejected", async () => {
    const { alice, db } = await setup();
    for (const extra of [{ password: "hunter2" }, { username: "me" }, { cookie: "a=b" }, { apiKey: "k" }, { token: "t" }]) {
      const res = await alice("POST", "/api/sources", { ...valid, ...extra });
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
    }
    expect((db.prepare("SELECT COUNT(*) AS n FROM sources").get() as { n: number }).n).toBe(0);
    expect((await alice("POST", "/api/sources", valid)).statusCode).toBe(201);
    const id = (await alice("GET", "/api/sources")).json().sources[0].id;
    expect((await alice("PATCH", `/api/sources/${id}`, { password: "x" })).statusCode).toBe(400);
  });

  it.each(["password: hunter2", "my API key = abc123", "token:xyz", "Cookie = session=1", "PWD: x"])(
    "refuses notes that look like a stored secret: %s", async (notes) => {
      const { alice } = await setup();
      expect((await alice("POST", "/api/sources", { name: "X", notes })).statusCode).toBe(400);
    },
  );

  it("allows ordinary notes that merely mention the words", async () => {
    const { alice } = await setup();
    expect((await alice("POST", "/api/sources", { name: "X", notes: "Renewal token arrives by email; ask the librarian about the password reset policy" })).statusCode).toBe(201);
  });

  it.each([
    ["javascript link", { homepageUrl: "javascript:alert(1)" }],
    ["file link", { homepageUrl: "file:///etc/passwd" }],
    ["link with credentials", { homepageUrl: "https://user:pw@example.com" }],
    ["http proxy", { proxyPrefix: "http://proxy.example.edu/login?url=" }],
    ["proxy with credentials", { proxyPrefix: "https://u:p@proxy.example.edu/" }],
    ["negative cost", { costAmount: -1 }],
    ["huge cost", { costAmount: 1e9 }],
    ["bad currency", { costCurrency: "dollars" }],
    ["bad period", { billingPeriod: "weekly" }],
    ["bad date", { renewsOn: "2027-13-45" }],
    ["date format", { renewsOn: "15/01/2027" }],
    ["empty name", { name: "  " }],
    ["long notes", { notes: "x".repeat(1001) }],
    ["bad type", { type: "shadow-library" }],
  ])("rejects %s", async (_n, bad) => {
    const { alice } = await setup();
    expect((await alice("POST", "/api/sources", { ...valid, ...bad })).statusCode).toBe(400);
  });

  it("caps how many sources one user can keep", async () => {
    const { alice, db } = await setup();
    const uid = (db.prepare("SELECT id FROM users WHERE email = 'alice@example.com'").get() as { id: string }).id;
    const ins = db.prepare("INSERT INTO sources (id, user_id, name) VALUES (?, ?, ?)");
    for (let i = 0; i < 200; i++) ins.run(`s${i}`, uid, `S${i}`);
    expect((await alice("POST", "/api/sources", { name: "one too many" })).statusCode).toBe(429);
  });

  it("are deleted with the account", async () => {
    const { alice, db } = await setup();
    await alice("POST", "/api/sources", valid);
    await alice("DELETE", "/api/me");
    expect((db.prepare("SELECT COUNT(*) AS n FROM sources").get() as { n: number }).n).toBe(0);
  });
});
