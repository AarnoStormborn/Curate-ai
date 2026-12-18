import { describe, expect, it } from "vitest";
import { createTestDb, MockEmbedder, signInCookie, testConfig } from "./helpers.js";
import { buildApp } from "../src/app.js";
import { createSearchService } from "../src/retrieval/search.js";
import { createIngestService } from "../src/services/ingest.js";
import { createGoogleClient } from "../src/auth/google.js";
import { hashToken } from "../src/auth/sessions.js";
import type { Config } from "../src/config.js";

/** A Google that accepts any code and returns the given claims, so the callback can be tested offline. */
function fakeGoogle(claims: Record<string, unknown>, overrides: Partial<Config> = {}) {
  const cfg = testConfig(overrides);
  const idToken = ["h", Buffer.from(JSON.stringify(claims)).toString("base64url"), "s"].join(".");
  const fetchFn = (async () => new Response(JSON.stringify({ id_token: idToken }), { status: 200 })) as typeof fetch;
  return createGoogleClient(
    { clientId: cfg.GOOGLE_CLIENT_ID, clientSecret: cfg.GOOGLE_CLIENT_SECRET, redirectUri: "http://localhost:5173/api/auth/google/callback" },
    fetchFn,
  );
}

const goodClaims = (extra: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: "test-client",
  exp: Math.floor(Date.now() / 1000) + 600,
  sub: "g-123",
  email: "reader@example.com",
  email_verified: true,
  name: "Reader",
  ...extra,
});

async function build(overrides: Partial<Config> = {}, claims: Record<string, unknown> = goodClaims()) {
  const db = createTestDb();
  const embedder = new MockEmbedder();
  const config = testConfig(overrides);
  const search = createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 });
  const ingest = createIngestService(db, embedder, config);
  const app = buildApp({ db, embedder, search, ingest, config, logger: false, google: fakeGoogle(claims, overrides) });
  await app.ready();
  return { app, db };
}

/** Run the sign-in dance and return the session cookie (name=value). */
async function signIn(app: Awaited<ReturnType<typeof build>>["app"]): Promise<string> {
  const start = await app.inject({ method: "GET", url: "/api/auth/google" });
  const jar = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
  const state = new URL(start.headers.location as string).searchParams.get("state");
  const cb = await app.inject({
    method: "GET",
    url: `/api/auth/google/callback?code=abc&state=${state}`,
    headers: { cookie: `oauth_state=${jar.oauth_state}; oauth_verifier=${jar.oauth_verifier}` },
  });
  const session = cb.cookies.find((c) => c.name === "curate_session");
  expect(session, `no session cookie, location=${cb.headers.location}`).toBeDefined();
  return `curate_session=${session!.value}`;
}

describe("Google sign-in", () => {
  it("redirects to Google with PKCE and a state cookie", async () => {
    const { app } = await build();
    const res = await app.inject({ method: "GET", url: "/api/auth/google" });
    expect(res.statusCode).toBe(302);
    const url = new URL(res.headers.location as string);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    const jar = Object.fromEntries(res.cookies.map((c) => [c.name, c]));
    expect(jar.oauth_state?.httpOnly).toBe(true);
    expect(jar.oauth_verifier?.httpOnly).toBe(true);
    expect(url.searchParams.get("state")).toBe(jar.oauth_state?.value);
  });

  it("is unavailable until Google credentials are configured", async () => {
    const db = createTestDb();
    const embedder = new MockEmbedder();
    const config = testConfig({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" });
    const app = buildApp({
      db, embedder, config, logger: false,
      search: createSearchService(db, embedder, { rerankTopN: 10, expansionsPerQuery: 3 }),
      ingest: createIngestService(db, embedder, config),
    });
    const res = await app.inject({ method: "GET", url: "/api/auth/google" });
    expect(res.statusCode).toBe(503);
  });

  it("signs the user in, creates the account once, and /me returns them", async () => {
    const { app, db } = await build();
    const cookie = await signIn(app);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user).toMatchObject({ email: "reader@example.com", name: "Reader", isAdmin: false });
    await signIn(app);
    expect((db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(1);
  });

  it("session cookie is HttpOnly and the token is stored only as a hash", async () => {
    const { app, db } = await build();
    const start = await app.inject({ method: "GET", url: "/api/auth/google" });
    const jar = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const cb = await app.inject({
      method: "GET", url: `/api/auth/google/callback?code=abc&state=${state}`,
      headers: { cookie: `oauth_state=${jar.oauth_state}; oauth_verifier=${jar.oauth_verifier}` },
    });
    const c = cb.cookies.find((x) => x.name === "curate_session")!;
    expect(c.httpOnly).toBe(true);
    expect(c.sameSite).toBe("Lax");
    const row = db.prepare("SELECT token_hash FROM sessions").get() as { token_hash: string };
    expect(row.token_hash).toBe(hashToken(c.value));
    expect(row.token_hash).not.toBe(c.value);
  });

  it("rejects a callback whose state does not match", async () => {
    const { app } = await build();
    const start = await app.inject({ method: "GET", url: "/api/auth/google" });
    const jar = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
    const res = await app.inject({
      method: "GET", url: "/api/auth/google/callback?code=abc&state=forged",
      headers: { cookie: `oauth_state=${jar.oauth_state}; oauth_verifier=${jar.oauth_verifier}` },
    });
    expect(res.headers.location).toContain("auth_error=oauth_failed");
    expect(res.cookies.find((c) => c.name === "curate_session")).toBeUndefined();
  });

  it("rejects a callback with no state cookie", async () => {
    const { app } = await build();
    const res = await app.inject({ method: "GET", url: "/api/auth/google/callback?code=abc&state=x" });
    expect(res.headers.location).toContain("auth_error=oauth_failed");
  });

  it.each([
    ["unverified email", { email_verified: false }],
    ["wrong audience", { aud: "someone-else" }],
    ["wrong issuer", { iss: "https://evil.example.com" }],
    ["expired token", { exp: Math.floor(Date.now() / 1000) - 10 }],
  ])("refuses an ID token with %s", async (_name, bad) => {
    const { app, db } = await build({}, goodClaims(bad));
    const start = await app.inject({ method: "GET", url: "/api/auth/google" });
    const jar = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const res = await app.inject({
      method: "GET", url: `/api/auth/google/callback?code=abc&state=${state}`,
      headers: { cookie: `oauth_state=${jar.oauth_state}; oauth_verifier=${jar.oauth_verifier}` },
    });
    expect(res.headers.location).toContain("auth_error=oauth_failed");
    expect((db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(0);
  });

  it("only lets allowlisted emails create an account", async () => {
    const { app, db } = await build({ SIGNUP_ALLOWLIST: "friend@example.com" });
    const start = await app.inject({ method: "GET", url: "/api/auth/google" });
    const jar = Object.fromEntries(start.cookies.map((c) => [c.name, c.value]));
    const state = new URL(start.headers.location as string).searchParams.get("state");
    const res = await app.inject({
      method: "GET", url: `/api/auth/google/callback?code=abc&state=${state}`,
      headers: { cookie: `oauth_state=${jar.oauth_state}; oauth_verifier=${jar.oauth_verifier}` },
    });
    expect(res.headers.location).toContain("auth_error=not_invited");
    expect((db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n).toBe(0);
  });

  it("matches accounts by Google subject, not email", async () => {
    const { app, db } = await build();
    await signIn(app);
    db.prepare("UPDATE users SET email = 'old@example.com'").run();
    await signIn(app);
    const rows = db.prepare("SELECT email FROM users").all() as Array<{ email: string }>;
    expect(rows).toEqual([{ email: "reader@example.com" }]);
  });
});

describe("sessions", () => {
  it("anonymous requests have no user", async () => {
    const { app } = await build();
    const me = await app.inject({ method: "GET", url: "/api/auth/me" });
    expect(me.json().user).toBeNull();
  });

  it("logout deletes the session server-side", async () => {
    const { app, db } = await build();
    const cookie = await signIn(app);
    const out = await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie } });
    expect(out.statusCode).toBe(204);
    expect((db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n).toBe(0);
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user).toBeNull();
  });

  it("expired sessions are refused and removed", async () => {
    const { app, db } = await build();
    const cookie = await signIn(app);
    db.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie } });
    expect(me.json().user).toBeNull();
    expect((db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n).toBe(0);
  });

  it("an unknown token is just anonymous", async () => {
    const { app } = await build();
    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: { cookie: "curate_session=nope" } });
    expect(me.json().user).toBeNull();
  });

  it("refuses writes from a foreign origin", async () => {
    const { app } = await build();
    const cookie = await signIn(app);
    const res = await app.inject({
      method: "POST", url: "/api/auth/logout", headers: { cookie, origin: "https://evil.example.com" },
    });
    expect(res.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST", url: "/api/auth/logout", headers: { cookie, origin: "http://localhost:5173" },
    });
    expect(ok.statusCode).toBe(204);
  });
});

describe("account data", () => {
  it("exports and deletes the account with its sessions", async () => {
    const { app, db } = await build();
    const cookie = await signIn(app);
    const exp = await app.inject({ method: "GET", url: "/api/me/export", headers: { cookie } });
    expect(exp.json().user.email).toBe("reader@example.com");
    const del = await app.inject({ method: "DELETE", url: "/api/me", headers: { cookie } });
    expect(del.statusCode).toBe(204);
    for (const t of ["users", "identities", "sessions"]) {
      expect((db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n).toBe(0);
    }
  });

  it("needs a session", async () => {
    const { app } = await build();
    expect((await app.inject({ method: "GET", url: "/api/me/export" })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/api/me" })).statusCode).toBe(401);
  });
});

describe("write routes are locked", () => {
  const doc = { title: "T", source: "s", sourceType: "manual", content: "some content here", tags: [], metadata: {} };

  it("anonymous callers get 401", async () => {
    const { app } = await build();
    expect((await app.inject({ method: "POST", url: "/api/documents", payload: doc })).statusCode).toBe(401);
    expect((await app.inject({ method: "DELETE", url: "/api/documents/x" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/ingest", payload: { mode: "seed" } })).statusCode).toBe(401);
  });

  it("ordinary users cannot ingest into the shared corpus", async () => {
    const { app, db } = await build();
    const cookie = signInCookie(db, "someone@example.com");
    expect((await app.inject({ method: "POST", url: "/api/ingest", payload: { mode: "seed" }, headers: { cookie } })).statusCode).toBe(403);
  });

  it("signed-in users can add their own (private) documents", async () => {
    const { app, db } = await build();
    const cookie = signInCookie(db, "someone@example.com");
    const res = await app.inject({ method: "POST", url: "/api/documents", payload: doc, headers: { cookie } });
    expect(res.statusCode).toBe(201);
  });

  it("admins can ingest", async () => {
    const { app, db } = await build({ ADMIN_EMAILS: "boss@example.com" });
    const cookie = signInCookie(db, "boss@example.com");
    const res = await app.inject({ method: "POST", url: "/api/ingest", payload: { mode: "seed" }, headers: { cookie } });
    expect(res.statusCode).toBe(202);
  });

  it("search and reads stay public", async () => {
    const { app } = await build();
    expect((await app.inject({ method: "GET", url: "/api/search?q=hello" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/documents" })).statusCode).toBe(200);
  });
});

describe("dev sign-in", () => {
  const body = { email: "dev@example.com" };

  it("is off by default", async () => {
    const { app } = await build();
    expect((await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: body })).statusCode).toBe(404);
  });

  it("works when enabled on loopback", async () => {
    const { app } = await build({ AUTH_DEV: "true" });
    const res = await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.cookies.some((c) => c.name === "curate_session")).toBe(true);
  });

  it("is refused when the server is not bound to loopback", async () => {
    const { app } = await build({ AUTH_DEV: "true", HOST: "0.0.0.0" });
    expect((await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: body })).statusCode).toBe(404);
  });
});
