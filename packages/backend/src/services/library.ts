import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { LibraryEntry, LibraryStatus, ProgressEvent } from "@curate-ai/shared";

/** The mutable part of a library item that reading events change. */
export interface ProgressState {
  status: LibraryStatus;
  statusManual: boolean;
  percent: number | null;
  pages: number[];
  pageCount: number | null;
  startedAt: string | null;
  finishedAt: string | null;
}

const FINISHED_AT = 90;
const MAX_PAGES = 10_000;

/**
 * Apply one reading event. Pure, so the rules are easy to test:
 *  - percent only ever goes up (PDF: distinct pages / page count; text: furthest scroll);
 *  - status moves unread -> reading on the first event and to finished at 90%, unless the user set it;
 *  - link-only items have no percent and keep whatever status the user chose.
 */
export function applyProgress(state: ProgressState, ev: ProgressEvent, linkOnly: boolean, now: string): ProgressState {
  if (linkOnly) return state;
  const pageCount = ev.pageCount ?? state.pageCount;
  const merged = new Set(state.pages);
  for (const p of ev.pagesRead ?? []) if (!pageCount || p <= pageCount) merged.add(p);
  const pages = [...merged].sort((a, b) => a - b).slice(0, MAX_PAGES);

  const fromPages = pageCount ? Math.round((100 * pages.length) / pageCount) : 0;
  const fromScroll = ev.position && "scroll" in ev.position ? Math.round(ev.position.scroll * 100) : 0;
  const percent = Math.min(100, Math.max(state.percent ?? 0, fromPages, fromScroll));

  let { status, startedAt, finishedAt } = state;
  if (!state.statusManual) {
    if (percent >= FINISHED_AT) {
      if (status !== "finished") finishedAt = now;
      status = "finished";
    } else if (status === "unread") {
      status = "reading";
    }
    startedAt = startedAt ?? now;
  }
  return { ...state, status, percent, pages, pageCount: pageCount ?? null, startedAt, finishedAt };
}

interface Row {
  id: string; user_id: string; document_id: string; saved_at: string; status: LibraryStatus; status_manual: number;
  percent: number | null; last_position: string | null; pages_read: string; page_count: number | null; seconds_read: number;
  started_at: string | null; finished_at: string | null; last_read_at: string | null;
  title: string; source: string; url: string | null; metadata: string; has_file: number;
}

const SELECT = `
  SELECT li.*, d.title, d.source, d.url, d.metadata,
         EXISTS (SELECT 1 FROM files f WHERE f.document_id = d.id AND f.user_id = li.user_id) AS has_file
  FROM library_items li JOIN documents d ON d.id = li.document_id`;

const isLinkOnly = (r: Pick<Row, "metadata" | "has_file">): boolean =>
  r.has_file === 0 && (JSON.parse(r.metadata) as { linkOnly?: boolean }).linkOnly === true;

const toItem = (r: Row): LibraryEntry => ({
  documentId: r.document_id,
  title: r.title,
  source: r.source,
  url: r.url,
  kind: (JSON.parse(r.metadata) as { kind?: string }).kind ?? null,
  hasFile: r.has_file === 1,
  savedAt: r.saved_at,
  status: r.status,
  statusManual: r.status_manual === 1,
  percent: r.percent,
  lastPosition: r.last_position ? JSON.parse(r.last_position) : null,
  pagesRead: (JSON.parse(r.pages_read) as number[]).length,
  pageCount: r.page_count,
  secondsRead: r.seconds_read,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  lastReadAt: r.last_read_at,
});

const rowFor = (db: Database.Database, userId: string, documentId: string): Row | undefined =>
  db.prepare(`${SELECT} WHERE li.user_id = ? AND li.document_id = ?`).get(userId, documentId) as Row | undefined;

export function getLibraryItem(db: Database.Database, userId: string, documentId: string): LibraryEntry | null {
  const r = rowFor(db, userId, documentId);
  return r ? toItem(r) : null;
}

/** Add a document to the library. The caller has already checked the document is visible to the user. */
export function addToLibrary(db: Database.Database, userId: string, documentId: string): { item: LibraryEntry; created: boolean } {
  const existing = rowFor(db, userId, documentId);
  if (existing) return { item: toItem(existing), created: false };
  db.prepare("INSERT INTO library_items (id, user_id, document_id) VALUES (?, ?, ?)").run(randomUUID(), userId, documentId);
  const r = rowFor(db, userId, documentId)!;
  // Link-only items have no percent; everything else starts at 0.
  if (!isLinkOnly(r)) db.prepare("UPDATE library_items SET percent = 0 WHERE id = ?").run(r.id);
  return { item: toItem(rowFor(db, userId, documentId)!), created: true };
}

export function removeFromLibrary(db: Database.Database, userId: string, documentId: string): boolean {
  return db.prepare("DELETE FROM library_items WHERE user_id = ? AND document_id = ?").run(userId, documentId).changes > 0;
}

export interface ListOptions {
  status?: LibraryStatus;
  tag?: string;
  collection?: string;
  sort?: "recent" | "saved" | "title";
  limit: number;
  offset: number;
}

export function listLibrary(db: Database.Database, userId: string, o: ListOptions): LibraryEntry[] {
  const order =
    o.sort === "title" ? "d.title COLLATE NOCASE ASC"
    : o.sort === "saved" ? "li.saved_at DESC"
    : "COALESCE(li.last_read_at, li.saved_at) DESC";
  const rows = db
    .prepare(
      `${SELECT} WHERE li.user_id = ? ${o.status ? "AND li.status = ?" : ""}
       ${o.tag ? "AND EXISTS (SELECT 1 FROM taggings g JOIN tags t ON t.id = g.tag_id WHERE t.user_id = li.user_id AND t.name = ? AND g.target_type = 'document' AND g.target_id = li.document_id)" : ""}
       ${o.collection ? "AND EXISTS (SELECT 1 FROM collection_items ci JOIN collections c ON c.id = ci.collection_id WHERE c.user_id = li.user_id AND c.id = ? AND ci.document_id = li.document_id)" : ""}
       ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(userId, ...(o.status ? [o.status] : []), ...(o.tag ? [o.tag] : []), ...(o.collection ? [o.collection] : []), o.limit, o.offset) as Row[];
  return rows.map(toItem);
}

/** The user's own choice. It sticks: later reading never overrides it. */
export function setStatus(db: Database.Database, userId: string, documentId: string, status: LibraryStatus): LibraryEntry | null {
  const r = rowFor(db, userId, documentId);
  if (!r) return null;
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE library_items SET status = ?, status_manual = 1,
       started_at = CASE WHEN ? != 'unread' THEN COALESCE(started_at, ?) ELSE NULL END,
       finished_at = CASE WHEN ? = 'finished' THEN COALESCE(finished_at, ?) ELSE NULL END
     WHERE id = ?`,
  ).run(status, status, now, status, now, r.id);
  return getLibraryItem(db, userId, documentId);
}

/** Record a reading event. Opening a document creates its library item. */
export function recordProgress(db: Database.Database, userId: string, documentId: string, ev: ProgressEvent): LibraryEntry {
  return db.transaction(() => {
    addToLibrary(db, userId, documentId);
    const r = rowFor(db, userId, documentId)!;
    const now = new Date().toISOString();
    const next = applyProgress(
      {
        status: r.status, statusManual: r.status_manual === 1, percent: r.percent,
        pages: JSON.parse(r.pages_read) as number[], pageCount: r.page_count, startedAt: r.started_at, finishedAt: r.finished_at,
      },
      ev,
      isLinkOnly(r),
      now,
    );

    // Time is added once per eventId, so a retried heartbeat cannot double count.
    let seconds = Math.round(ev.secondsDelta ?? 0);
    if (ev.eventId) {
      const fresh = db.prepare("INSERT OR IGNORE INTO progress_events (user_id, event_id) VALUES (?, ?)").run(userId, ev.eventId).changes > 0;
      if (!fresh) seconds = 0;
      db.prepare("DELETE FROM progress_events WHERE user_id = ? AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 days')").run(userId);
    }
    if (seconds > 0) {
      db.prepare(
        `INSERT INTO reading_days (user_id, date, seconds_read) VALUES (?, ?, ?)
         ON CONFLICT (user_id, date) DO UPDATE SET seconds_read = seconds_read + excluded.seconds_read`,
      ).run(userId, now.slice(0, 10), seconds);
    }

    db.prepare(
      `UPDATE library_items SET status = ?, percent = ?, pages_read = ?, page_count = ?, started_at = ?, finished_at = ?,
         last_position = COALESCE(?, last_position), seconds_read = seconds_read + ?, last_read_at = ? WHERE id = ?`,
    ).run(
      next.status, next.percent, JSON.stringify(next.pages), next.pageCount, next.startedAt, next.finishedAt,
      ev.position ? JSON.stringify(ev.position) : null, seconds, now, r.id,
    );
    return getLibraryItem(db, userId, documentId)!;
  })();
}

/** Clear percent, pages, position and status. Notes and time spent are kept. */
export function resetProgress(db: Database.Database, userId: string, documentId: string): LibraryEntry | null {
  const r = rowFor(db, userId, documentId);
  if (!r) return null;
  db.prepare(
    `UPDATE library_items SET status = 'unread', status_manual = 0, percent = ?, pages_read = '[]', last_position = NULL,
       started_at = NULL, finished_at = NULL WHERE id = ?`,
  ).run(isLinkOnly(r) ? null : 0, r.id);
  return getLibraryItem(db, userId, documentId);
}
