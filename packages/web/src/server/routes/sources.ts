import { Hono } from "hono";
import { SourcePatch, SourceWrite } from "@curate-ai/shared";
import type { App } from "../env.js";
import { body, requireUser, userId } from "../http.js";
import { createSource, deleteSource, getSource, listSources, updateSource } from "../sources.js";

const MAX_SOURCES_PER_USER = 200;
const missing = { error: "not_found" } as const;

/** Where a user reads from and what they pay for. Names, costs and renewal dates only, never logins. */
export const sources = new Hono<App>()
  .get("/sources", requireUser, async (c) => c.json({ sources: await listSources(c.env.DB, userId(c)) }))
  .get("/sources/:id", requireUser, async (c) => {
    const s = await getSource(c.env.DB, userId(c), c.req.param("id"));
    return s ? c.json(s) : c.json(missing, 404);
  })
  .post("/sources", requireUser, async (c) => {
    const input = await body(c, SourceWrite);
    if ((await listSources(c.env.DB, userId(c))).length >= MAX_SOURCES_PER_USER) return c.json({ error: "source_limit_reached" }, 429);
    return c.json(await createSource(c.env.DB, userId(c), input), 201);
  })
  .patch("/sources/:id", requireUser, async (c) => {
    const s = await updateSource(c.env.DB, userId(c), c.req.param("id"), await body(c, SourcePatch));
    return s ? c.json(s) : c.json(missing, 404);
  })
  .delete("/sources/:id", requireUser, async (c) =>
    (await deleteSource(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  );
