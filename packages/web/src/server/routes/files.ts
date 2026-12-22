import { createHash, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { DiscoverImportRequest, DiscoveryProvider, UrlImportRequest } from "@curate-ai/shared";
import { all, get, run } from "../db.js";
import { DiscoveryUnavailable, MAX_DISCOVER_PER_PROVIDER, discover } from "../discovery.js";
import { MAX_DOCS_PER_USER, addDocument, countOwned, deleteDocument, documentOwner } from "../documents.js";
import type { App } from "../env.js";
import { body, requireUser, userId } from "../http.js";
import { MAX_ACTIVE_JOBS, activeJobs, enqueue } from "../jobs.js";
import { parseRange } from "../range.js";
import { requestIndex } from "../vectors.js";

// A Worker has 128 MB of memory and both upload and text extraction hold the whole file.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const QUOTA_BYTES = 250 * 1024 * 1024;
const missing = { error: "not_found" } as const;

/** Display name from an uploaded filename: no path, no control characters, no extension. */
function titleFromFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/\.pdf$/i, "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "Untitled PDF").slice(0, 300);
}

const used = async (c: Context<App>): Promise<number> =>
  (await get<{ n: number }>(c.env.DB, "SELECT COALESCE(SUM(bytes), 0) AS n FROM files WHERE user_id = ?", userId(c)))!.n;

/** Store the uploaded PDF against `documentId`, or a new private document when it is null. */
async function upload(c: Context<App>, documentId: string | null): Promise<Response> {
  const uid = userId(c);
  const tooLarge = () => c.json({ error: "file_too_large", maxBytes: MAX_FILE_BYTES }, 413);
  // Refuse before reading the body into memory. The margin covers the multipart wrapping.
  if (Number(c.req.header("content-length") ?? 0) > MAX_FILE_BYTES + 65_536) return tooLarge();
  const form = await c.req.raw.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "no_file" }, 400);
  if (file.size > MAX_FILE_BYTES) return tooLarge();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (Buffer.from(bytes.subarray(0, 5)).toString("latin1") !== "%PDF-") return c.json({ error: "unsupported_file_type" }, 415);
  if ((await used(c)) + bytes.length > QUOTA_BYTES) return c.json({ error: "quota_exceeded", quotaBytes: QUOTA_BYTES }, 413);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const dup = await get<{ id: string; document_id: string }>(c.env.DB, "SELECT id, document_id FROM files WHERE user_id = ? AND sha256 = ? LIMIT 1", uid, sha256);
  if (dup) return c.json({ error: "duplicate_file", documentId: dup.document_id, fileId: dup.id }, 409);

  const originalName = file.name ? file.name.slice(0, 255) : null;
  let docId = documentId;
  if (!docId) {
    const typed = String(form?.get("title") ?? "").trim().slice(0, 300);
    const title = typed || titleFromFilename(file.name);
    // Searchable by title at first; a background job adds the text once the PDF has been read.
    docId = (await addDocument(c.env.DB, { title, url: null, source: "Upload", sourceType: "manual", summary: null, content: title, tags: [], metadata: { kind: "paper", originalName } }, uid)).documentId;
  }
  const id = randomUUID();
  const key = `${uid}/${id}.pdf`;
  try {
    await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: "application/pdf" } });
    await run(
      c.env.DB,
      "INSERT INTO files (id, user_id, document_id, sha256, bytes, mime, original_name, storage_key) VALUES (?, ?, ?, ?, ?, 'application/pdf', ?, ?)",
      id, uid, docId, sha256, bytes.length, originalName, key,
    );
  } catch (e) {
    await c.env.FILES.delete(key).catch(() => undefined);
    if (!documentId) await deleteDocument(c.env.DB, docId);
    throw e;
  }
  if (!documentId) await requestIndex(c.env, docId);
  // Searchable text is a bonus: the upload has succeeded, so a full queue is not an error.
  if ((await activeJobs(c.env, uid)) < MAX_ACTIVE_JOBS) await enqueue(c.env, "extract-text", uid, { documentId: docId }).catch((e) => console.warn("could not queue extraction", e));
  return c.json({ documentId: docId, fileId: id, bytes: bytes.length }, 201);
}

interface FileRow { id: string; sha256: string; bytes: number; storage_key: string }
const ownFile = (c: Context<App>, id: string) =>
  get<FileRow>(c.env.DB, "SELECT id, sha256, bytes, storage_key FROM files WHERE id = ? AND user_id = ?", id, userId(c));

/** Uploads, downloads, link import, discovery and job status. */
export const files = new Hono<App>()
  .post("/documents/upload", requireUser, async (c) => {
    if ((await countOwned(c.env.DB, userId(c))) >= MAX_DOCS_PER_USER) return c.json({ error: "document_limit_reached", limit: MAX_DOCS_PER_USER }, 429);
    return upload(c, null);
  })
  .post("/documents/:id/file", requireUser, async (c) => {
    const id = c.req.param("id");
    if ((await documentOwner(c.env.DB, id)) !== userId(c)) return c.json(missing, 404);
    if (await get(c.env.DB, "SELECT 1 AS ok FROM files WHERE document_id = ? AND user_id = ?", id, userId(c))) return c.json({ error: "already_has_file" }, 409);
    return upload(c, id);
  })
  .post("/documents/:id/extract", requireUser, async (c) => {
    const id = c.req.param("id");
    if ((await documentOwner(c.env.DB, id)) !== userId(c)) return c.json(missing, 404);
    if (!(await get(c.env.DB, "SELECT 1 AS ok FROM files WHERE document_id = ? AND user_id = ?", id, userId(c)))) return c.json({ error: "no_file" }, 409);
    return c.json({ jobId: await enqueue(c.env, "extract-text", userId(c), { documentId: id }) }, 202);
  })
  .get("/files/:id", requireUser, async (c) => {
    const file = await ownFile(c, c.req.param("id"));
    if (!file) return c.json(missing, 404);
    const range = parseRange(c.req.header("range"), file.bytes);
    if (range === "invalid") return c.json({ error: "range_not_satisfiable" }, 416, { "content-range": `bytes */${file.bytes}` });
    const length = range ? range.end - range.start + 1 : file.bytes;
    const blob = await c.env.FILES.get(file.storage_key, range ? { range: { offset: range.start, length } } : undefined);
    if (!blob) return c.json(missing, 404);
    return new Response(blob.body as unknown as ReadableStream, {
      status: range ? 206 : 200,
      headers: {
        "content-type": "application/pdf",
        "content-length": String(length),
        ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${file.bytes}` } : {}),
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "content-disposition": 'inline; filename="document.pdf"',
        "accept-ranges": "bytes",
        etag: `"${file.sha256}"`,
        "cache-control": "private, max-age=3600",
      },
    });
  })
  // Remove the file but keep the document (it becomes a link again).
  .delete("/files/:id", requireUser, async (c) => {
    const file = await ownFile(c, c.req.param("id"));
    if (!file) return c.json(missing, 404);
    await run(c.env.DB, "DELETE FROM files WHERE id = ?", file.id);
    await c.env.FILES.delete(file.storage_key);
    return c.body(null, 204);
  })
  .get("/me/usage", requireUser, async (c) =>
    c.json({ fileBytes: await used(c), fileQuotaBytes: QUOTA_BYTES, maxFileBytes: MAX_FILE_BYTES, documents: await countOwned(c.env.DB, userId(c)), documentLimit: MAX_DOCS_PER_USER }),
  )
  .post("/documents/url", requireUser, async (c) => {
    const input = await body(c, UrlImportRequest);
    return c.json({ jobId: await enqueue(c.env, "import-url", userId(c), input) }, 202);
  })
  .get("/discover", requireUser, async (c) => {
    const q = c.req.query();
    const text = (q.q ?? "").trim().replace(/\s+/g, " ");
    if (text.length < 2 || text.length > 200) return c.json({ error: "validation_error", details: { q: ["Use 2 to 200 characters."] } }, 400);
    const one = DiscoveryProvider.safeParse(q.provider);
    const limit = Math.min(Math.max(Number(q.limit ?? 10) || 10, 1), MAX_DISCOVER_PER_PROVIDER);
    try {
      return c.json(await discover(c.env.DB, c.env.OPENALEX_MAILTO ?? "", userId(c), text, { providers: one.success ? [one.data] : ["openalex", "arxiv"], limit }));
    } catch (e) {
      if (e instanceof DiscoveryUnavailable) return c.json({ error: "discovery_unavailable", message: e.message }, 502);
      throw e;
    }
  })
  .post("/discover/import", requireUser, async (c) => {
    const input = await body(c, DiscoverImportRequest);
    return c.json({ jobId: await enqueue(c.env, "import-discovery", userId(c), input) }, 202);
  })
  // A job is visible only to the user who started it.
  .get("/jobs/:id", requireUser, async (c) => {
    const [job] = await all<{ id: string; status: string; result: string | null; error: string | null }>(
      c.env.DB, "SELECT id, status, result, error FROM jobs WHERE id = ? AND user_id = ?", c.req.param("id"), userId(c),
    );
    if (!job) return c.json(missing, 404);
    const result = job.result ? (JSON.parse(job.result) as { documentId?: string }) : null;
    return c.json({
      id: job.id,
      status: job.status === "succeeded" ? "done" : job.status,
      ...(result?.documentId ? { documentId: result.documentId } : {}),
      ...(job.error ? { error: job.error } : {}),
      ...(result ? { result } : {}),
    });
  });
