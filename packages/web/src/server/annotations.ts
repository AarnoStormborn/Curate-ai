import { randomUUID } from "node:crypto";
import type { Anchor, AnnotationWrite, AnnotationView } from "@curate-ai/shared";
import { all, get, run, type DB } from "./db.js";
import { RuleError } from "./errors.js";
import { toFtsQuery } from "./fts.js";

export const MAX_ANNOTATIONS_PER_USER = 5000;

const invalid = (m: string) => new RuleError("invalid", m, "invalid_annotation");
const notFound = (m: string) => new RuleError("not_found", m);

interface Row {
  id: string; document_id: string; file_id: string | null; parent_id: string | null; kind: AnnotationView["kind"];
  color: AnnotationView["color"]; body_md: string; anchor_json: string | null; created_at: string; updated_at: string;
}

const toView = (r: Row): AnnotationView => ({
  id: r.id, documentId: r.document_id, fileId: r.file_id, parentId: r.parent_id, kind: r.kind, color: r.color,
  bodyMd: r.body_md, anchor: r.anchor_json ? (JSON.parse(r.anchor_json) as Anchor) : null,
  createdAt: r.created_at, updatedAt: r.updated_at,
});

const COLUMNS = "id, document_id, file_id, parent_id, kind, color, body_md, anchor_json, created_at, updated_at";

export async function getAnnotation(db: DB, userId: string, id: string): Promise<AnnotationView | null> {
  const r = await get<Row>(db, `SELECT ${COLUMNS} FROM annotations WHERE id = ? AND user_id = ?`, id, userId);
  return r ? toView(r) : null;
}

/**
 * Create an annotation. The caller has already checked that the document is visible to the user.
 *  - highlight: needs an anchor; text is optional.
 *  - bookmark: needs an anchor; no text.
 *  - note: needs text; an anchor is optional (none = a note on the whole document).
 *  - a reply (parentId): a note with no anchor, under a top-level highlight or note on the same document.
 */
export async function createAnnotation(db: DB, userId: string, input: AnnotationWrite): Promise<AnnotationView> {
  const body = (input.bodyMd ?? "").trim();
  const { kind } = input;

  if (input.parentId) {
    if (kind !== "note") throw invalid("Only notes can be replies.");
    if (input.anchor) throw invalid("A reply has no anchor of its own.");
    const parent = await get<{ document_id: string; parent_id: string | null; kind: string }>(db, "SELECT document_id, parent_id, kind FROM annotations WHERE id = ? AND user_id = ?", input.parentId, userId);
    if (!parent || parent.document_id !== input.documentId) throw notFound("No such annotation to reply to.");
    if (parent.parent_id) throw invalid("Replies cannot be nested.");
    if (parent.kind === "bookmark") throw invalid("Bookmarks cannot have replies.");
  }
  if ((kind === "highlight" || kind === "bookmark") && !input.anchor) throw invalid(`A ${kind} needs an anchor.`);
  if (kind === "bookmark" && body) throw invalid("A bookmark has no text.");
  if (kind === "note" && !body) throw invalid("A note needs text.");

  if (input.fileId) {
    const ok = await get(db, "SELECT 1 AS ok FROM files WHERE id = ? AND user_id = ? AND document_id = ?", input.fileId, userId, input.documentId);
    if (!ok) throw notFound("No such file on that document.");
  }
  const { n } = (await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM annotations WHERE user_id = ?", userId))!;
  if (n >= MAX_ANNOTATIONS_PER_USER) throw new RuleError("limit", "You have reached the annotation limit.", "annotation_limit");

  const id = randomUUID();
  await run(
    db,
    "INSERT INTO annotations (id, user_id, document_id, file_id, parent_id, kind, color, body_md, anchor_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, userId, input.documentId, input.fileId ?? null, input.parentId ?? null, kind, input.color ?? "yellow", body, input.anchor ? JSON.stringify(input.anchor) : null,
  );
  return (await getAnnotation(db, userId, id))!;
}

/** Change text or colour. Kind and anchor never change. Emptying a note is refused: delete it instead. */
export async function updateAnnotation(db: DB, userId: string, id: string, patch: { bodyMd?: string | undefined; color?: AnnotationView["color"] | undefined }): Promise<AnnotationView> {
  const cur = await getAnnotation(db, userId, id);
  if (!cur) throw notFound("No such annotation.");
  const body = patch.bodyMd === undefined ? cur.bodyMd : patch.bodyMd.trim();
  if (cur.kind === "bookmark" && body) throw invalid("A bookmark has no text.");
  if (cur.kind === "note" && !body) throw invalid("A note needs text.");
  await run(db, "UPDATE annotations SET body_md = ?, color = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", body, patch.color ?? cur.color, id);
  return (await getAnnotation(db, userId, id))!;
}

/** Deleting a highlight or note deletes its replies. */
export async function deleteAnnotation(db: DB, userId: string, id: string): Promise<boolean> {
  return (await run(db, "DELETE FROM annotations WHERE id = ? AND user_id = ?", id, userId)) > 0;
}

/** Everything the user wrote on one document: top-level items by position in the paper, replies after their parent. */
export async function listForDocument(db: DB, userId: string, documentId: string): Promise<AnnotationView[]> {
  const rows = (await all<Row>(db, `SELECT ${COLUMNS} FROM annotations WHERE user_id = ? AND document_id = ? ORDER BY created_at, rowid`, userId, documentId)).map(toView);
  const page = (a: AnnotationView): number => (a.anchor && a.anchor.type === "pdf" ? a.anchor.page : a.anchor ? 0 : Number.MAX_SAFE_INTEGER);
  const top = rows.filter((a) => !a.parentId).sort((a, b) => page(a) - page(b));
  return top.flatMap((t) => [t, ...rows.filter((r) => r.parentId === t.id)]);
}

export interface SearchHit extends AnnotationView {
  documentTitle: string;
}

export interface SearchOptions {
  q?: string | undefined;
  documentId?: string | undefined;
  kind?: AnnotationView["kind"] | undefined;
  limit: number;
  offset: number;
}

/** Search or browse your own annotations. With `q`, ranked by relevance over note text and highlighted quotes; otherwise newest first. */
export async function searchAnnotations(db: DB, userId: string, o: SearchOptions): Promise<SearchHit[]> {
  const where: string[] = ["a.user_id = ?"];
  const args: Array<string | number> = [userId];
  if (o.documentId) { where.push("a.document_id = ?"); args.push(o.documentId); }
  if (o.kind) { where.push("a.kind = ?"); args.push(o.kind); }

  let from = "annotations a";
  let order = "a.created_at DESC, a.rowid DESC";
  if (o.q !== undefined && o.q.trim() !== "") {
    const match = toFtsQuery(o.q);
    if (!match) return [];
    from = "annotations_fts f JOIN annotations a ON a.id = f.annotation_id";
    where.push("annotations_fts MATCH ?", "f.user_id = ?");
    args.push(match, userId);
    order = "bm25(annotations_fts, 1.0, 0.5) ASC";
  }
  const rows = await all<Row & { document_title: string }>(
    db,
    `SELECT ${COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, d.title AS document_title
     FROM ${from} JOIN documents d ON d.id = a.document_id
     WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args, o.limit, o.offset,
  );
  return rows.map((r) => ({ ...toView(r), documentTitle: r.document_title }));
}
