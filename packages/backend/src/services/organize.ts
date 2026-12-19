import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

/** A rule the caller broke; routes turn it into a response. */
export class OrganizeError extends Error {
  constructor(
    public readonly code: "invalid" | "not_found" | "conflict" | "limit",
    message: string,
  ) {
    super(message);
    this.name = "OrganizeError";
  }
}

export const MAX_TAGS_PER_USER = 200;
export const MAX_TAGS_PER_DOCUMENT = 30;
export const MAX_LINKS_PER_USER = 2000;

export interface TagView { id: string; name: string }

/** Tidy a tag name: collapse whitespace, 1-40 characters, no control characters. */
export function cleanTagName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 40) throw new OrganizeError("invalid", "A tag is 1 to 40 characters.");
  return name;
}

export function listTags(db: Database.Database, userId: string): Array<TagView & { count: number }> {
  return db
    .prepare(
      `SELECT t.id, t.name, COUNT(g.target_id) AS count FROM tags t LEFT JOIN taggings g ON g.tag_id = t.id
       WHERE t.user_id = ? GROUP BY t.id ORDER BY t.name COLLATE NOCASE`,
    )
    .all(userId) as Array<TagView & { count: number }>;
}

export function tagsForDocument(db: Database.Database, userId: string, documentId: string): TagView[] {
  return db
    .prepare(
      `SELECT t.id, t.name FROM tags t JOIN taggings g ON g.tag_id = t.id
       WHERE t.user_id = ? AND g.target_type = 'document' AND g.target_id = ? ORDER BY t.name COLLATE NOCASE`,
    )
    .all(userId, documentId) as TagView[];
}

/** Attach a tag to a document, creating the tag if new. Same name in any case is the same tag. */
export function addTag(db: Database.Database, userId: string, documentId: string, rawName: string): { tag: TagView; created: boolean } {
  const name = cleanTagName(rawName);
  return db.transaction(() => {
    let tag = db.prepare("SELECT id, name FROM tags WHERE user_id = ? AND name = ?").get(userId, name) as TagView | undefined;
    if (!tag) {
      const { n } = db.prepare("SELECT COUNT(*) AS n FROM tags WHERE user_id = ?").get(userId) as { n: number };
      if (n >= MAX_TAGS_PER_USER) throw new OrganizeError("limit", "You have reached the tag limit.");
      tag = { id: randomUUID(), name };
      db.prepare("INSERT INTO tags (id, user_id, name) VALUES (?, ?, ?)").run(tag.id, userId, name);
    }
    const already = db.prepare("SELECT 1 FROM taggings WHERE tag_id = ? AND target_type = 'document' AND target_id = ?").get(tag.id, documentId);
    if (already) return { tag, created: false };
    if (tagsForDocument(db, userId, documentId).length >= MAX_TAGS_PER_DOCUMENT) throw new OrganizeError("limit", "That document has the most tags allowed.");
    db.prepare("INSERT INTO taggings (tag_id, target_type, target_id) VALUES (?, 'document', ?)").run(tag.id, documentId);
    return { tag, created: true };
  })();
}

export function removeTagFromDocument(db: Database.Database, userId: string, documentId: string, tagId: string): boolean {
  const owned = db.prepare("SELECT 1 FROM tags WHERE id = ? AND user_id = ?").get(tagId, userId);
  if (!owned) return false;
  return db.prepare("DELETE FROM taggings WHERE tag_id = ? AND target_type = 'document' AND target_id = ?").run(tagId, documentId).changes > 0;
}

export function renameTag(db: Database.Database, userId: string, tagId: string, rawName: string): TagView {
  const name = cleanTagName(rawName);
  const clash = db.prepare("SELECT id FROM tags WHERE user_id = ? AND name = ? AND id != ?").get(userId, name, tagId);
  if (clash) throw new OrganizeError("conflict", "You already have a tag with that name.");
  const r = db.prepare("UPDATE tags SET name = ? WHERE id = ? AND user_id = ?").run(name, tagId, userId);
  if (r.changes === 0) throw new OrganizeError("not_found", "No such tag.");
  return { id: tagId, name };
}

export function deleteTag(db: Database.Database, userId: string, tagId: string): boolean {
  return db.prepare("DELETE FROM tags WHERE id = ? AND user_id = ?").run(tagId, userId).changes > 0;
}

export interface LinkView {
  id: string; fromType: "document"; fromId: string; toType: "document"; toId: string; label: string; createdAt: string;
}
interface LinkRow { id: string; from_type: "document"; from_id: string; to_type: "document"; to_id: string; label: string; created_at: string }
const toLink = (r: LinkRow): LinkView => ({ id: r.id, fromType: r.from_type, fromId: r.from_id, toType: r.to_type, toId: r.to_id, label: r.label, createdAt: r.created_at });

/** Connect two documents. A link is the same in either direction, so linking B to A again returns the existing one. */
export function createLink(db: Database.Database, userId: string, fromId: string, toId: string, label: string): { link: LinkView; created: boolean } {
  if (fromId === toId) throw new OrganizeError("invalid", "A document cannot be linked to itself.");
  const existing = db
    .prepare(
      `SELECT * FROM links WHERE user_id = ? AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))`,
    )
    .get(userId, fromId, toId, toId, fromId) as LinkRow | undefined;
  if (existing) return { link: toLink(existing), created: false };
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM links WHERE user_id = ?").get(userId) as { n: number };
  if (n >= MAX_LINKS_PER_USER) throw new OrganizeError("limit", "You have reached the link limit.");
  const id = randomUUID();
  db.prepare("INSERT INTO links (id, user_id, from_type, from_id, to_type, to_id, label) VALUES (?, ?, 'document', ?, 'document', ?, ?)").run(id, userId, fromId, toId, label);
  return { link: toLink(db.prepare("SELECT * FROM links WHERE id = ?").get(id) as LinkRow), created: true };
}

export function listLinks(db: Database.Database, userId: string, documentId?: string): LinkView[] {
  const rows = documentId
    ? (db.prepare("SELECT * FROM links WHERE user_id = ? AND (from_id = ? OR to_id = ?) ORDER BY created_at").all(userId, documentId, documentId) as LinkRow[])
    : (db.prepare("SELECT * FROM links WHERE user_id = ? ORDER BY created_at").all(userId) as LinkRow[]);
  return rows.map(toLink);
}

export function deleteLink(db: Database.Database, userId: string, id: string): boolean {
  return db.prepare("DELETE FROM links WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
}
