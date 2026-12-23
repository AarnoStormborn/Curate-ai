import { Hono } from "hono";
import { CollectionItemWrite, CollectionOrder, CollectionPatch, CollectionWrite } from "@curate-ai/shared";
import { addItem, collectionsForDocument, createCollection, deleteCollection, getCollection, listCollections, listItems, removeItem, reorder, updateCollection } from "../collections.js";
import { getDocument } from "../documents.js";
import type { App } from "../env.js";
import { body, requireUser, userId } from "../http.js";

const missing = { error: "not_found" } as const;

export const collections = new Hono<App>()
  .get("/collections", requireUser, async (c) => c.json({ collections: await listCollections(c.env.DB, userId(c)) }))
  .post("/collections", requireUser, async (c) => {
    const { name, description } = await body(c, CollectionWrite);
    return c.json(await createCollection(c.env.DB, userId(c), name, description), 201);
  })
  .get("/collections/:id", requireUser, async (c) => {
    const id = c.req.param("id");
    const found = await getCollection(c.env.DB, userId(c), id);
    return found ? c.json({ ...found, items: await listItems(c.env.DB, userId(c), id) }) : c.json(missing, 404);
  })
  .patch("/collections/:id", requireUser, async (c) =>
    c.json(await updateCollection(c.env.DB, userId(c), c.req.param("id"), await body(c, CollectionPatch))),
  )
  .delete("/collections/:id", requireUser, async (c) =>
    (await deleteCollection(c.env.DB, userId(c), c.req.param("id"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .post("/collections/:id/items", requireUser, async (c) => {
    const { documentId } = await body(c, CollectionItemWrite);
    const id = c.req.param("id");
    if (!(await getCollection(c.env.DB, userId(c), id)) || !(await getDocument(c.env.DB, documentId, userId(c)))) return c.json(missing, 404);
    const { added } = await addItem(c.env.DB, userId(c), id, documentId);
    return c.json({ items: await listItems(c.env.DB, userId(c), id) }, added ? 201 : 200);
  })
  .delete("/collections/:id/items/:documentId", requireUser, async (c) =>
    (await removeItem(c.env.DB, userId(c), c.req.param("id"), c.req.param("documentId"))) ? c.body(null, 204) : c.json(missing, 404),
  )
  .put("/collections/:id/order", requireUser, async (c) => {
    const { documentIds } = await body(c, CollectionOrder);
    return c.json({ items: await reorder(c.env.DB, userId(c), c.req.param("id"), documentIds) });
  })
  .get("/documents/:id/collections", requireUser, async (c) => {
    const id = c.req.param("id");
    if (!(await getDocument(c.env.DB, id, userId(c)))) return c.json(missing, 404);
    return c.json({ collections: await collectionsForDocument(c.env.DB, userId(c), id) });
  });
