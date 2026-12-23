import { Hono } from "hono";
import { z } from "zod";
import { AnnotationKind, AnnotationPatch, AnnotationWrite } from "@curate-ai/shared";
import { createAnnotation, deleteAnnotation, getAnnotation, listForDocument, searchAnnotations, updateAnnotation } from "../annotations.js";
import { getDocument } from "../documents.js";
import type { App } from "../env.js";
import { body, requireUser, userId } from "../http.js";
import { addTag, createLink, deleteLink, deleteTag, listLinks, listTags, removeTagFromDocument, renameTag, tagsForDocument } from "../organize.js";

const missing = { error: "not_found" } as const;
const Name = z.object({ name: z.string().max(200) }).strict();
const Link = z
  .object({
    fromType: z.literal("document"),
    fromId: z.string().min(1).max(100),
    toType: z.literal("document"),
    toId: z.string().min(1).max(100),
    label: z.string().trim().max(200).optional(),
  })
  .strict();

/** Highlights, notes, tags and links. All private to their author, even on public documents. */
export const notes = new Hono<App>()
  .get("/documents/:id/annotations", requireUser, async (c) => {
    const id = c.req.param("id");
    if (!(await getDocument(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    return c.json({ annotations: await listForDocument(c.env.DB, userId(c), id) });
  })
  .get("/annotations", requireUser, async (c) => {
    const q = c.req.query();
    const kind = AnnotationKind.safeParse(q.kind);
    const annotations = await searchAnnotations(c.env.DB, userId(c), {
      q: q.q?.slice(0, 500),
      documentId: q.documentId,
      kind: kind.success ? kind.data : undefined,
      limit: Math.min(Number(q.limit ?? 50) || 50, 200),
      offset: Math.max(Number(q.offset ?? 0) || 0, 0),
    });
    return c.json({ annotations });
  })
  .post("/annotations", requireUser, async (c) => {
    const input = await body(c, AnnotationWrite);
    if (!(await getDocument(c.env.DB, input.documentId, userId(c)))) return c.json(missing, 404);
    return c.json(await createAnnotation(c.env.DB, userId(c), input), 201);
  })
  .get("/annotations/:id", requireUser, async (c) => {
    const a = await getAnnotation(c.env.DB, userId(c), c.req.param("id"));
    return a ? c.json(a) : c.json(missing, 404);
  })
  .patch("/annotations/:id", requireUser, async (c) =>
    c.json(await updateAnnotation(c.env.DB, userId(c), c.req.param("id"), await body(c, AnnotationPatch))),
  )
  .delete("/annotations/:id", requireUser, async (c) =>
    (await deleteAnnotation(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .get("/tags", requireUser, async (c) => c.json({ tags: await listTags(c.env.DB, userId(c)) }))
  .get("/documents/:id/tags", requireUser, async (c) => {
    const id = c.req.param("id");
    if (!(await getDocument(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    return c.json({ tags: await tagsForDocument(c.env.DB, userId(c), id) });
  })
  .post("/documents/:id/tags", requireUser, async (c) => {
    const { name } = await body(c, Name);
    const id = c.req.param("id");
    if (!(await getDocument(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    const out = await addTag(c.env.DB, userId(c), id, name);
    return c.json(out.tag, out.created ? 201 : 200);
  })
  .delete("/documents/:id/tags/:tagId", requireUser, async (c) =>
    (await removeTagFromDocument(c.env.DB, userId(c), c.req.param("id"), c.req.param("tagId"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .patch("/tags/:id", requireUser, async (c) => c.json(await renameTag(c.env.DB, userId(c), c.req.param("id"), (await body(c, Name)).name)))
  .delete("/tags/:id", requireUser, async (c) =>
    (await deleteTag(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .get("/links", requireUser, async (c) => c.json({ links: await listLinks(c.env.DB, userId(c), c.req.query("documentId")) }))
  .post("/links", requireUser, async (c) => {
    const { fromId, toId, label } = await body(c, Link);
    const db = c.env.DB;
    if (!(await getDocument(db, fromId, userId(c))) || !(await getDocument(db, toId, userId(c)))) return c.json(missing, 404);
    const out = await createLink(db, userId(c), fromId, toId, label ?? "");
    return c.json(out.link, out.created ? 201 : 200);
  })
  .delete("/links/:id", requireUser, async (c) =>
    (await deleteLink(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  );
