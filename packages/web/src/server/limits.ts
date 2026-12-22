import type { MiddlewareHandler } from "hono";
import type { App } from "./env.js";

const AUTH = /^\/api\/auth\/(google|dev-login|logout)/;
// Each of these reaches an outside service, stores a file or runs a model.
const EXPENSIVE = /^\/api\/(discover|documents(\/url|\/upload)?$|documents\/[^/]+\/(file|extract)$|ingest|admin)/;

export const rateLimit: MiddlewareHandler<App> = async (c, next) => {
  const path = c.req.path;
  const write = c.req.method !== "GET";
  const limiter = AUTH.test(path) ? c.env.LIMIT_AUTH : EXPENSIVE.test(path) && (write || path === "/api/discover") ? c.env.LIMIT_EXPENSIVE : c.env.LIMIT_API;
  // Cloudflare sets this header; a client cannot choose it.
  const key = c.get("user")?.id ?? c.req.header("cf-connecting-ip") ?? "local";
  if (!(await limiter.limit({ key })).success) return c.json({ error: "rate_limited" }, 429);
  await next();
};
