import { timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { createGoogleClient, newCodeVerifier } from "../google.js";
import type { App } from "../env.js";
import { SESSION_COOKIE, createSession, deleteSession, randomToken } from "../sessions.js";
import { findOrCreateUser } from "../users.js";
import { body, isLocalDev, secure } from "../http.js";

const DevLogin = z.object({ email: z.string().email(), name: z.string().max(100).optional() });
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const google = (c: Context<App>) =>
  createGoogleClient({
    clientId: c.env.GOOGLE_CLIENT_ID ?? "",
    clientSecret: c.env.GOOGLE_CLIENT_SECRET ?? "",
    redirectUri: c.env.PUBLIC_URL.replace(/\/+$/, "") + "/api/auth/google/callback",
  });

async function signIn(c: Context<App>, userId: string): Promise<void> {
  const s = await createSession(c.env.DB, userId);
  setCookie(c, SESSION_COOKIE, s.token, { path: "/", httpOnly: true, sameSite: "Lax", secure: secure(c), expires: new Date(s.expiresAt) });
}

export const auth = new Hono<App>()
  .get("/auth/me", (c) => c.json({ user: c.get("user"), providers: { google: google(c).enabled, dev: isLocalDev(c) } }))
  .get("/auth/google", (c) => {
    const g = google(c);
    if (!g.enabled) return c.json({ error: "google_sign_in_not_configured" }, 503);
    const state = randomToken();
    const verifier = newCodeVerifier();
    const opts = { path: "/api/auth", httpOnly: true, sameSite: "Lax" as const, secure: secure(c), maxAge: 600 };
    setCookie(c, "oauth_state", state, opts);
    setCookie(c, "oauth_verifier", verifier, opts);
    return c.redirect(g.authorizationUrl(state, verifier));
  })
  .get("/auth/google/callback", async (c) => {
    const home = (q = "") => c.redirect(c.env.PUBLIC_URL.replace(/\/+$/, "") + "/" + q);
    const state = getCookie(c, "oauth_state");
    const verifier = getCookie(c, "oauth_verifier");
    // One-time values: drop them whatever happens next.
    deleteCookie(c, "oauth_state", { path: "/api/auth" });
    deleteCookie(c, "oauth_verifier", { path: "/api/auth" });
    const { code, state: returned, error } = c.req.query();
    if (error || !code || !returned || !state || !verifier || !same(returned, state)) return home("?auth_error=oauth_failed");
    try {
      const id = await findOrCreateUser(c.env.DB, await google(c).exchange(code, verifier), c.env.SIGNUP_ALLOWLIST);
      if (!id) return home("?auth_error=not_invited");
      await signIn(c, id);
      return home();
    } catch (e) {
      console.warn("google sign-in failed", (e as Error).message);
      return home("?auth_error=oauth_failed");
    }
  })
  .post("/auth/dev-login", async (c) => {
    if (!isLocalDev(c)) return c.json({ error: "not_found" }, 404);
    const { email, name } = await body(c, DevLogin);
    const id = await findOrCreateUser(c.env.DB, { provider: "dev", subject: email.toLowerCase(), email, name: name ?? email, avatarUrl: null }, c.env.SIGNUP_ALLOWLIST);
    if (!id) return c.json({ error: "not_invited" }, 403);
    await signIn(c, id);
    return c.json({ ok: true });
  })
  .post("/auth/logout", async (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) await deleteSession(c.env.DB, token);
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    return c.body(null, 204);
  });
