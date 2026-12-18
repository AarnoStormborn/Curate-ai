import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import type Database from "better-sqlite3";
import { z } from "zod";
import type { Config } from "../config.js";
import { ZodValidationError } from "../app.js";
import { newCodeVerifier, type GoogleClient } from "./google.js";
import { clearSessionCookie, isSecure, requireUser, setSessionCookie } from "./plugin.js";
import { SESSION_COOKIE, createSession, deleteSession, randomToken } from "./sessions.js";
import { deleteUser, exportUser, findOrCreateUser } from "./users.js";
import { storageKeysForUser } from "../db/files.js";
import type { FileStore } from "../storage/file-store.js";

interface AuthRouteOptions {
  db: Database.Database;
  config: Config;
  google: GoogleClient;
  /** Enable the passwordless dev sign-in. Only ever true for a loopback-bound dev server. */
  devLogin: boolean;
  files: FileStore;
}

const STATE_COOKIE = "oauth_state";
const VERIFIER_COOKIE = "oauth_verifier";
const OAUTH_PATH = "/api/auth";

// Sign-in endpoints are brute-force and abuse targets: keep them tight, per client IP.
const AUTH_LIMIT = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };

const DevLogin = z.object({ email: z.string().email(), name: z.string().max(100).optional() });

const sameString = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function authRoutes(app: FastifyInstance, opts: AuthRouteOptions): void {
  const { db, config, google } = opts;
  const home = (query = ""): string => config.PUBLIC_URL.replace(/\/+$/, "") + "/" + query;
  const failed = (reply: FastifyReply, code: string): FastifyReply => reply.redirect(home(`?auth_error=${code}`));
  const oauthCookie = { path: OAUTH_PATH, httpOnly: true, sameSite: "lax" as const, secure: isSecure(config) };

  app.get("/api/auth/me", async (req) => ({
    user: req.user,
    providers: { google: google.enabled, dev: opts.devLogin },
  }));

  app.get("/api/auth/google", AUTH_LIMIT, async (_req, reply) => {
    if (!google.enabled) return reply.code(503).send({ error: "google_sign_in_not_configured" });
    const state = randomToken();
    const verifier = newCodeVerifier();
    void reply.setCookie(STATE_COOKIE, state, { ...oauthCookie, maxAge: 600 });
    void reply.setCookie(VERIFIER_COOKIE, verifier, { ...oauthCookie, maxAge: 600 });
    return reply.redirect(google.authorizationUrl(state, verifier));
  });

  app.get("/api/auth/google/callback", AUTH_LIMIT, async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const state = req.cookies[STATE_COOKIE];
    const verifier = req.cookies[VERIFIER_COOKIE];
    // One-time values: always drop them, whatever happens next.
    void reply.clearCookie(STATE_COOKIE, oauthCookie);
    void reply.clearCookie(VERIFIER_COOKIE, oauthCookie);

    if (q.error || !q.code || !q.state || !state || !verifier || !sameString(q.state, state)) {
      return failed(reply, "oauth_failed");
    }
    let profile;
    try {
      profile = await google.exchange(q.code, verifier);
    } catch (err) {
      req.log.warn({ err: (err as Error).message }, "google sign-in failed");
      return failed(reply, "oauth_failed");
    }
    const result = findOrCreateUser(db, profile, config.SIGNUP_ALLOWLIST);
    if ("denied" in result) return failed(reply, "not_invited");

    const session = createSession(db, result.userId, config.SESSION_DAYS);
    setSessionCookie(reply, config, session.token, session.expiresAt);
    return reply.redirect(home());
  });

  if (opts.devLogin) {
    app.post("/api/auth/dev-login", AUTH_LIMIT, async (req, reply) => {
      const parsed = DevLogin.safeParse(req.body);
      if (!parsed.success) throw new ZodValidationError(parsed.error.flatten());
      const result = findOrCreateUser(
        db,
        {
          provider: "dev",
          subject: parsed.data.email.toLowerCase(),
          email: parsed.data.email,
          name: parsed.data.name ?? parsed.data.email,
          avatarUrl: null,
        },
        config.SIGNUP_ALLOWLIST,
      );
      if ("denied" in result) return reply.code(403).send({ error: "not_invited" });
      const session = createSession(db, result.userId, config.SESSION_DAYS);
      setSessionCookie(reply, config, session.token, session.expiresAt);
      return { ok: true };
    });
  }

  app.post("/api/auth/logout", AUTH_LIMIT, async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) deleteSession(db, token);
    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });

  app.get("/api/me/export", { preHandler: requireUser }, async (req) => exportUser(db, req.user!.id));

  app.delete("/api/me", { preHandler: requireUser }, async (req, reply) => {
    const keys = storageKeysForUser(db, req.user!.id);
    deleteUser(db, req.user!.id);
    await Promise.all(keys.map((k) => opts.files.delete(k).catch((err) => req.log.warn({ err }, "could not remove file blob"))));
    clearSessionCookie(reply, config);
    return reply.code(204).send();
  });
}
