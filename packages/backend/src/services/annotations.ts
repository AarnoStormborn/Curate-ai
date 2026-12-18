import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Anchor, AnnotationInput, AnnotationView } from "@curate-ai/shared";
import { toFtsQuery } from "../retrieval/bm25.js";

/** A rule the caller broke; the route turns it into a 400 with this message. */
export class AnnotationError extends Error {
  constructor(
    public readonly code: "invalid" | "not_found" | "limit",
    message: string,
  ) {
    super(message);
    this.name = "AnnotationError";
  }
}

export const MAX_ANNOTATIONS_PER_USER = 5000;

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

export function getAnnotation(db: Database.Database, userId: string, id: string): AnnotationView | null {
  const r = db.prepare(`SELECT ${COLUMNS} FROM annotations WHERE id = ? AND user_id = ?`).get(id, userId) as Row | undefined;
  return r ? toView(r) : null;
}

/**
 * Create an annotation. The caller has already checked that the document is visible to the user.
 *  - highlight: needs an anchor; text is optional.
 *  - bookmark: needs an anchor; no text.
 *  - note: needs text; an anchor is optional (none = a note on the whole document).
 *  - a reply (parentId): a note with no anchor, under a top-level highlight or note on the same document.
 */
export function createAnnotation(db: Database.Database, userId: string, input: AnnotationInput): AnnotationView {
  const body = (input.bodyMd ?? "").trim();
  const { kind } = input;

  if (input.parentId) {
    if (kind !== "note") throw new AnnotationError("invalid", "Only notes can be replies.");
    if (input.anchor) throw new AnnotationError("invalid", "A reply has no anchor of its own.");
    const parent = db.prepare("SELECT document_id, parent_id, kind FROM annotations WHERE id = ? AND user_id = ?").get(input.parentId, userId) as
      | { document_id: string; parent_id: string | null; kind: string }
      | undefined;
    if (!parent || parent.document_id !== input.documentId) throw new AnnotationError("not_found", "No such annotation to reply to.");
    if (parent.parent_id) throw new AnnotationError("invalid", "Replies cannot be nested.");
    if (parent.kind === "bookmark") throw new AnnotationError("invalid", "Bookmarks cannot have replies.");
  }
  if ((kind === "highlight" || kind === "bookmark") && !input.anchor) throw new AnnotationError("invalid", `A ${kind} needs an anchor.`);
  if (kind === "bookmark" && body) throw new AnnotationError("invalid", "A bookmark has no text.");
  if (kind === "note" && !body) throw new AnnotationError("invalid", "A note needs text.");

  if (input.fileId) {
    const ok = db.prepare("SELECT 1 FROM files WHERE id = ? AND user_id = ? AND document_id = ?").get(input.fileId, userId, input.documentId);
    if (!ok) throw new AnnotationError("not_found", "No such file on that document.");
  }
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM annotations WHERE user_id = ?").get(userId) as { n: number };
  if (n >= MAX_ANNOTATIONS_PER_USER) throw new AnnotationError("limit", "You have reached the annotation limit.");

  const id = randomUUID();
  db.prepare(
    "INSERT INTO annotations (id, user_id, document_id, file_id, parent_id, kind, color, body_md, anchor_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, userId, input.documentId, input.fileId ?? null, input.parentId ?? null, kind, input.color ?? "yellow", body, input.anchor ? JSON.stringify(input.anchor) : null);
  return getAnnotation(db, userId, id)!;
}

/** Change text or colour. Kind and anchor never change. Emptying a note is refused: delete it instead. */
export function updateAnnotation(db: Database.Database, userId: string, id: string, patch: { bodyMd?: string | undefined; color?: AnnotationView["color"] | undefined }): AnnotationView {
  const cur = getAnnotation(db, userId, id);
  if (!cur) throw new AnnotationError("not_found", "No such annotation.");
  const body = patch.bodyMd === undefined ? cur.bodyMd : patch.bodyMd.trim();
  if (cur.kind === "bookmark" && body) throw new AnnotationError("invalid", "A bookmark has no text.");
  if (cur.kind === "note" && !body) throw new AnnotationError("invalid", "A note needs text.");
  db.prepare("UPDATE annotations SET body_md = ?, color = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?").run(body, patch.color ?? cur.color, id);
  return getAnnotation(db, userId, id)!;
}

/** Deleting a highlight or note deletes its replies. */
export function deleteAnnotation(db: Database.Database, userId: string, id: string): boolean {
  return db.prepare("DELETE FROM annotations WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}

/** Everything the user wrote on one document: top-level items by position in the paper, replies after their parent. */
export function listForDocument(db: Database.Database, userId: string, documentId: string): AnnotationView[] {
  const rows = (db.prepare(`SELECT ${COLUMNS} FROM annotations WHERE user_id = ? AND document_id = ? ORDER BY created_at, rowid`).all(userId, documentId) as Row[]).map(toView);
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
export function searchAnnotations(db: Database.Database, userId: string, o: SearchOptions): SearchHit[] {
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
  const rows = db
    .prepare(
      `SELECT ${COLUMNS.split(", ").map((c) => `a.${c}`).join(", ")}, d.title AS document_title
       FROM ${from} JOIN documents d ON d.id = a.document_id
       WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...args, o.limit, o.offset) as Array<Row & { document_title: string }>;
  return rows.map((r) => ({ ...toView(r), documentTitle: r.document_title }));
}
