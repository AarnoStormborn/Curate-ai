import { Hono } from "hono";
import { LibraryPatch, LibraryStatus, ProgressEvent } from "@curate-ai/shared";
import { get } from "../db.js";
import { getDocument as visible } from "../documents.js";
import type { App } from "../env.js";
import { body, requireUser, userId } from "../http.js";
import { addToLibrary, getLibraryItem, listLibrary, recordProgress, removeFromLibrary, resetProgress, setStatus } from "../library.js";
import { readerMode } from "../readerMode.js";

const missing = { error: "not_found" } as const;

export const library = new Hono<App>()
  .get("/documents/:id/reader", async (c) => {
    const db = c.env.DB;
    const id = c.req.param("id");
    const viewer = c.get("user")?.id ?? null;
    const doc = await visible(db, id, viewer);
    if (!doc) return c.json(missing, 404);
    const file = viewer ? await get<{ id: string }>(db, "SELECT id FROM files WHERE user_id = ? AND document_id = ?", viewer, id) : null;
    const item = viewer ? await getLibraryItem(db, viewer, id) : null;
    const read = viewer ? await get<{ pages_read: string }>(db, "SELECT pages_read FROM library_items WHERE user_id = ? AND document_id = ?", viewer, id) : null;
    const { metadata } = doc;
    const how = readerMode({ url: doc.url ?? null, content: doc.content, metadata }, file);
    const authors = Array.isArray(metadata.authors) ? metadata.authors.filter((a): a is string => typeof a === "string") : [];
    return c.json({
      document: { id: doc.id, title: doc.title, authors, year: doc.publishedAt ? Number(doc.publishedAt.slice(0, 4)) || null : null, url: doc.url ?? null },
      ...how,
      ...(how.mode === "text" ? { text: doc.content } : {}),
      lastPosition: item?.lastPosition ?? null,
      pagesRead: JSON.parse(read?.pages_read ?? "[]") as number[],
      percent: item?.percent ?? null,
      status: item?.status ?? "unread",
    });
  })
  .get("/library", requireUser, async (c) => {
    const q = c.req.query();
    const status = LibraryStatus.safeParse(q.status);
    const sort = (["recent", "saved", "title"] as const).find((s) => s === q.sort);
    const items = await listLibrary(c.env.DB, userId(c), {
      ...(status.success ? { status: status.data } : {}),
      ...(sort ? { sort } : {}),
      ...(q.tag ? { tag: q.tag.slice(0, 40) } : {}),
      ...(q.collection ? { collection: q.collection.slice(0, 100) } : {}),
      limit: Math.min(Number(q.limit ?? 50) || 50, 200),
      offset: Math.max(Number(q.offset ?? 0) || 0, 0),
    });
    return c.json({ items });
  })
  .get("/library/:id", requireUser, async (c) => {
    const item = await getLibraryItem(c.env.DB, userId(c), c.req.param("id"));
    return item ? c.json({ item }) : c.json(missing, 404);
  })
  .put("/library/:id", requireUser, async (c) => {
    const id = c.req.param("id");
    if (!(await visible(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    const { item, created } = await addToLibrary(c.env.DB, userId(c), id);
    return c.json({ item }, created ? 201 : 200);
  })
  .delete("/library/:id", requireUser, async (c) =>
    (await removeFromLibrary(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .patch("/library/:id", requireUser, async (c) => {
    const { status } = await body(c, LibraryPatch);
    const item = await setStatus(c.env.DB, userId(c), c.req.param("id"), status);
    return item ? c.json({ item }) : c.json(missing, 404);
  })
  .post("/library/:id/progress", requireUser, async (c) => {
    const ev = await body(c, ProgressEvent);
    const id = c.req.param("id");
    if (!(await visible(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    const item = await recordProgress(c.env.DB, userId(c), id, ev);
    return c.json({ item, percent: item.percent, status: item.status });
  })
  .post("/library/:id/reset", requireUser, async (c) => {
    const item = await resetProgress(c.env.DB, userId(c), c.req.param("id"));
    return item ? c.json({ item }) : c.json(missing, 404);
  });
