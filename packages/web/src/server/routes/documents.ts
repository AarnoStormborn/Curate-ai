import { Hono } from "hono";
import { deleteCookie } from "hono/cookie";
import { DocumentInput, DocumentPatch } from "@curate-ai/shared";
import { deleteUser, exportUser } from "../account.js";
import { all } from "../db.js";
import { MAX_DOCS_PER_USER, addDocument, countOwned, deleteDocument, documentOwner, editDocument, getDocument, listDocuments } from "../documents.js";
import type { App } from "../env.js";
import { body, requireUser, secure, userId } from "../http.js";
import { PRIVACY_VERSION, privacyNotice } from "../legal/privacy.js";
import { SESSION_COOKIE } from "../sessions.js";
import { getSource } from "../sources.js";
import { removeVectors, requestIndex } from "../vectors.js";
import { buildWorkbench } from "../workbench.js";

const missing = { error: "not_found" } as const;

export const documents = new Hono<App>()
  .get("/documents", async (c) => {
    const q = c.req.query();
    const limit = Math.min(Number(q.limit ?? 50) || 50, 200);
    const offset = Math.max(Number(q.offset ?? 0) || 0, 0);
    return c.json({ documents: await listDocuments(c.env.DB, limit, offset, c.get("user")?.id ?? null) });
  })
  .get("/documents/:id", async (c) => {
    const id = c.req.param("id");
    const document = await getDocument(c.env.DB, id, c.get("user")?.id ?? null);
    if (!document) return c.json(missing, 404);
    const chunks = await all(c.env.DB, "SELECT id, chunk_index AS chunkIndex, content FROM document_chunks WHERE document_id = ? ORDER BY chunk_index", id);
    return c.json({ document, chunks });
  })
  // Anything a user adds is private to them.
  .post("/documents", requireUser, async (c) => {
    const input = await body(c, DocumentInput);
    if ((await countOwned(c.env.DB, userId(c))) >= MAX_DOCS_PER_USER) return c.json({ error: "document_limit_reached", limit: MAX_DOCS_PER_USER }, 429);
    const out = await addDocument(c.env.DB, { ...input, sourceType: "manual" }, userId(c));
    if (out.skipped) return c.json({ error: "duplicate_url", documentId: out.documentId }, 409);
    await requestIndex(c.env, out.documentId);
    return c.json({ documentId: out.documentId, chunkCount: 0 }, 201);
  })
  .patch("/documents/:id", requireUser, async (c) => {
    const patch = await body(c, DocumentPatch);
    const id = c.req.param("id");
    if ((await documentOwner(c.env.DB, id)) !== userId(c)) return c.json(missing, 404);
    const source = patch.sourceId ? await getSource(c.env.DB, userId(c), patch.sourceId) : null;
    if (patch.sourceId && !source) return c.json(missing, 404);
    await editDocument(c.env.DB, id, patch.title, patch.sourceId === undefined ? undefined : { id: patch.sourceId, name: source?.name ?? null });
    return c.json({ document: await getDocument(c.env.DB, id, userId(c)) });
  })
  // Owners delete their own documents. Only admins can delete public ones.
  .delete("/documents/:id", requireUser, async (c) => {
    const id = c.req.param("id");
    const owner = await documentOwner(c.env.DB, id);
    if (owner === undefined || (owner !== null && owner !== userId(c))) return c.json(missing, 404);
    if (owner === null && !c.get("user")!.isAdmin) return c.json({ error: "forbidden" }, 403);
    const keys = (await all<{ storage_key: string }>(c.env.DB, "SELECT storage_key FROM files WHERE document_id = ?", id)).map((r) => r.storage_key);
    await removeVectors(c.env, [id]);
    await deleteDocument(c.env.DB, id);
    if (keys.length) await c.env.FILES.delete(keys);
    return c.body(null, 204);
  })
  .get("/workbench", requireUser, async (c) => c.json(await buildWorkbench(c.env.DB, userId(c))))
  .get("/me/export", requireUser, async (c) => c.json(await exportUser(c.env.DB, userId(c))))
  .delete("/me", requireUser, async (c) => {
    await deleteUser(c.env, userId(c));
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: secure(c) });
    return c.body(null, 204);
  })
  .get("/privacy", (c) => {
    c.header("cache-control", "public, max-age=3600");
    return c.json({ version: PRIVACY_VERSION, text: privacyNotice(c.env.CONTACT_EMAIL) });
  });
