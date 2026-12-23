import { randomUUID } from "node:crypto";
import { all, get, run, type DB } from "./db.js";
import { RuleError } from "./errors.js";

export const MAX_TAGS_PER_USER = 200;
export const MAX_TAGS_PER_DOCUMENT = 30;
export const MAX_LINKS_PER_USER = 2000;

export interface TagView { id: string; name: string }

/** Tidy a tag name: collapse whitespace, 1-40 characters, no control characters. */
export function cleanTagName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > 40) throw new RuleError("invalid", "A tag is 1 to 40 characters.");
  return name;
}

export const listTags = (db: DB, userId: string): Promise<Array<TagView & { count: number }>> =>
  all(
    db,
    `SELECT t.id, t.name, COUNT(g.target_id) AS count FROM tags t LEFT JOIN taggings g ON g.tag_id = t.id
     WHERE t.user_id = ? GROUP BY t.id ORDER BY t.name COLLATE NOCASE`,
    userId,
  );

export const tagsForDocument = (db: DB, userId: string, documentId: string): Promise<TagView[]> =>
  all(
    db,
    `SELECT t.id, t.name FROM tags t JOIN taggings g ON g.tag_id = t.id
     WHERE t.user_id = ? AND g.target_type = 'document' AND g.target_id = ? ORDER BY t.name COLLATE NOCASE`,
    userId, documentId,
  );

/** Attach a tag to a document, creating the tag if new. Same name in any case is the same tag. */
export async function addTag(db: DB, userId: string, documentId: string, rawName: string): Promise<{ tag: TagView; created: boolean }> {
  const name = cleanTagName(rawName);
  const find = () => get<TagView>(db, "SELECT id, name FROM tags WHERE user_id = ? AND name = ?", userId, name);
  let tag = await find();
  if (tag && (await get(db, "SELECT 1 AS ok FROM taggings WHERE tag_id = ? AND target_type = 'document' AND target_id = ?", tag.id, documentId))) {
    return { tag, created: false };
  }
  // Both limits are checked before anything is written.
  if ((await tagsForDocument(db, userId, documentId)).length >= MAX_TAGS_PER_DOCUMENT) throw new RuleError("limit", "That document has the most tags allowed.");
  if (!tag) {
    const { n } = (await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM tags WHERE user_id = ?", userId))!;
    if (n >= MAX_TAGS_PER_USER) throw new RuleError("limit", "You have reached the tag limit.");
    await run(db, "INSERT OR IGNORE INTO tags (id, user_id, name) VALUES (?, ?, ?)", randomUUID(), userId, name);
    tag = (await find())!;
  }
  const added = await run(db, "INSERT OR IGNORE INTO taggings (tag_id, target_type, target_id) VALUES (?, 'document', ?)", tag.id, documentId);
  return { tag, created: added > 0 };
}

export async function removeTagFromDocument(db: DB, userId: string, documentId: string, tagId: string): Promise<boolean> {
  return (
    (await run(
      db,
      "DELETE FROM taggings WHERE tag_id = (SELECT id FROM tags WHERE id = ? AND user_id = ?) AND target_type = 'document' AND target_id = ?",
      tagId, userId, documentId,
    )) > 0
  );
}

export async function renameTag(db: DB, userId: string, tagId: string, rawName: string): Promise<TagView> {
  const name = cleanTagName(rawName);
  if (await get(db, "SELECT id FROM tags WHERE user_id = ? AND name = ? AND id != ?", userId, name, tagId)) {
    throw new RuleError("conflict", "You already have a tag with that name.");
  }
  if (!(await get(db, "SELECT id FROM tags WHERE id = ? AND user_id = ?", tagId, userId))) throw new RuleError("not_found", "No such tag.");
  await run(db, "UPDATE tags SET name = ? WHERE id = ? AND user_id = ?", name, tagId, userId);
  return { id: tagId, name };
}

export async function deleteTag(db: DB, userId: string, tagId: string): Promise<boolean> {
  // changes counts cascaded rows too, so only "more than none" is meaningful.
  return (await run(db, "DELETE FROM tags WHERE id = ? AND user_id = ?", tagId, userId)) > 0;
}

export interface LinkView {
  id: string; fromType: "document"; fromId: string; toType: "document"; toId: string; label: string; createdAt: string;
}
interface LinkRow { id: string; from_type: "document"; from_id: string; to_type: "document"; to_id: string; label: string; created_at: string }
const toLink = (r: LinkRow): LinkView => ({ id: r.id, fromType: r.from_type, fromId: r.from_id, toType: r.to_type, toId: r.to_id, label: r.label, createdAt: r.created_at });

/** Connect two documents. A link is the same in either direction, so linking B to A again returns the existing one. */
export async function createLink(db: DB, userId: string, fromId: string, toId: string, label: string): Promise<{ link: LinkView; created: boolean }> {
  if (fromId === toId) throw new RuleError("invalid", "A document cannot be linked to itself.");
  const existing = await get<LinkRow>(
    db,
    "SELECT * FROM links WHERE user_id = ? AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))",
    userId, fromId, toId, toId, fromId,
  );
  if (existing) return { link: toLink(existing), created: false };
  const { n } = (await get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM links WHERE user_id = ?", userId))!;
  if (n >= MAX_LINKS_PER_USER) throw new RuleError("limit", "You have reached the link limit.");
  const id = randomUUID();
  await run(db, "INSERT INTO links (id, user_id, from_type, from_id, to_type, to_id, label) VALUES (?, ?, 'document', ?, 'document', ?, ?)", id, userId, fromId, toId, label);
  return { link: toLink((await get<LinkRow>(db, "SELECT * FROM links WHERE id = ?", id))!), created: true };
}

export async function listLinks(db: DB, userId: string, documentId?: string): Promise<LinkView[]> {
  const rows = documentId
    ? await all<LinkRow>(db, "SELECT * FROM links WHERE user_id = ? AND (from_id = ? OR to_id = ?) ORDER BY created_at", userId, documentId, documentId)
    : await all<LinkRow>(db, "SELECT * FROM links WHERE user_id = ? ORDER BY created_at", userId);
  return rows.map(toLink);
}

export async function deleteLink(db: DB, userId: string, id: string): Promise<boolean> {
  return (await run(db, "DELETE FROM links WHERE id = ? AND user_id = ?", id, userId)) > 0;
}
