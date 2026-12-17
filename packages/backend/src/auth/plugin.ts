import cookie from "@fastify/cookie";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type Database from "better-sqlite3";
import type { Config } from "../config.js";
import { SESSION_COOKIE, resolveSession, type AuthUser } from "./sessions.js";
import { isAdminEmail } from "./users.js";

declare module "fastify" {
  interface FastifyRequest {
    /** The signed-in user, or null. Set for every request. */
    user: AuthUser | null;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const stripSlash = (s: string): string => s.trim().replace(/\/+$/, "");

export const isSecure = (config: Config): boolean => config.PUBLIC_URL.startsWith("https://");

export function setSessionCookie(reply: FastifyReply, config: Config, token: string, expiresAt: string): void {
  void reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: isSecure(config),
    expires: new Date(expiresAt),
  });
}

export function clearSessionCookie(reply: FastifyReply, config: Config): void {
  void reply.clearCookie(SESSION_COOKIE, { path: "/", httpOnly: true, sameSite: "lax", secure: isSecure(config) });
}

/**
 * Cookie parsing, CSRF origin check and session lookup. Registered on the root instance so the
 * hook covers every route, and `request.user` is available everywhere.
 */
export function registerAuth(app: FastifyInstance, deps: { db: Database.Database; config: Config }): void {
  const { db, config } = deps;
  const allowedOrigins = new Set(
    [...config.FRONTEND_ORIGIN.split(","), config.PUBLIC_URL].map(stripSlash).filter(Boolean),
  );

  void app.register(cookie);
  app.decorateRequest("user", null);

  // preHandler, not onRequest: the cookie plugin parses cookies in its own onRequest hook.
  app.addHook("preHandler", async (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies?.[SESSION_COOKIE];

    // Browsers always send Origin on cross-site writes. Refuse writes from an origin we do not serve.
    const origin = req.headers.origin;
    if (token && !SAFE_METHODS.has(req.method) && origin && !allowedOrigins.has(stripSlash(origin))) {
      return reply.code(403).send({ error: "bad_origin" });
    }
    if (!token) return;

    const found = resolveSession(db, token, config.SESSION_DAYS);
    if (!found) {
      clearSessionCookie(reply, config);
      return;
    }
    req.user = { ...found.user, isAdmin: isAdminEmail(found.user.email, config.ADMIN_EMAILS) };
    if (found.refreshedUntil) setSessionCookie(reply, config, token, found.refreshedUntil);
  });
}

/** Route guard: any signed-in user. */
export async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) await reply.code(401).send({ error: "unauthorized" });
}

/** Route guard: admins only (ADMIN_EMAILS). */
export async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (!req.user) await reply.code(401).send({ error: "unauthorized" });
  else if (!req.user.isAdmin) await reply.code(403).send({ error: "forbidden" });
}
