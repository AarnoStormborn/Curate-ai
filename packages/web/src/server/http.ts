import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import type { App, AuthUser } from "./env.js";

export const secure = (c: Context<App>): boolean => c.env.PUBLIC_URL.startsWith("https://");

/** The passwordless sign-in exists only when switched on AND the request is for this machine. */
export const isLocalDev = (c: Context<App>): boolean =>
  c.env.AUTH_DEV === "true" && ["localhost", "127.0.0.1"].includes(new URL(c.req.url).hostname);

const invalid = (details: unknown) => new HTTPException(400, { res: Response.json({ error: "validation_error", details }, { status: 400 }) });

export async function body<S extends z.ZodTypeAny>(c: Context<App>, schema: S): Promise<z.infer<S>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) throw invalid(parsed.error.flatten());
  return parsed.data as z.infer<S>;
}

export const requireUser: MiddlewareHandler<App> = async (c, next) => {
  if (!c.get("user")) return c.json({ error: "unauthorized" }, 401);
  await next();
};

/** Only for handlers behind requireUser. */
export const userId = (c: Context<App>): string => (c.get("user") as AuthUser).id;
