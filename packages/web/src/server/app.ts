import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { App } from "./env.js";
import { secure } from "./http.js";
import { get } from "./db.js";
import { SESSION_COOKIE, resolveSession } from "./sessions.js";
import { parseEmails } from "./users.js";
import { RuleError } from "./errors.js";
import { rateLimit } from "./limits.js";
import { auth } from "./routes/auth.js";
import { library } from "./routes/library.js";
import { sources } from "./routes/sources.js";
import { notes } from "./routes/notes.js";
import { collections } from "./routes/collections.js";
import { files } from "./routes/files.js";
import { insights } from "./routes/insights.js";
import { documents } from "./routes/documents.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);
const origin = (u: string): string => new URL(u).origin;

export const app = new Hono<App>().basePath("/api");

app.use(async (c, next) => {
  c.set("user", null);
  const token = getCookie(c, SESSION_COOKIE);
  // Browsers send Origin on cross-site writes: refuse writes from a site we do not serve.
  const from = c.req.header("origin");
  if (token && !SAFE.has(c.req.method) && from && from !== origin(c.req.url) && from !== origin(c.env.PUBLIC_URL)) {
    return c.json({ error: "bad_origin" }, 403);
  }
  if (token) {
    const found = await resolveSession(c.env.DB, token);
    if (!found) deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    else {
      c.set("user", { ...found.user, isAdmin: parseEmails(c.env.ADMIN_EMAILS).includes(found.user.email.toLowerCase()) });
      if (found.refreshedUntil) setCookie(c, SESSION_COOKIE, token, { path: "/", httpOnly: true, sameSite: "Lax", secure: secure(c), expires: new Date(found.refreshedUntil) });
    }
  }
  c.header("cache-control", "private, no-store");
  await next();
});

app.use(rateLimit);

app.get("/health", async (c) => {
  await get(c.env.DB, "SELECT 1");
  return c.json({ status: "ok", service: "curate-ai" });
});
app.route("/", auth);
app.route("/", files);
app.route("/", sources);
app.route("/", insights);
app.route("/", library);
app.route("/", notes);
app.route("/", collections);
app.route("/", documents);

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof RuleError) return c.json({ error: err.error, message: err.message }, err.status);
  console.error(err);
  return c.json({ error: "internal_error" }, 500);
});
