import type Database from "better-sqlite3";
import type { Workbench } from "@curate-ai/shared";

const DAY = 86_400_000;
const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

interface ItemRow {
  document_id: string; title: string; metadata: string; published_at: string | null; percent: number | null;
  page_count: number | null; pages_read: string; last_position: string | null; status: "unread" | "reading" | "finished";
}

/** The desk: what to pick up, how the week went, and an older note to revisit. All of it is the viewer's own data. */
export function buildWorkbench(db: Database.Database, userId: string, now = new Date()): Workbench {
  const reading = db
    .prepare(
      `SELECT li.document_id, d.title, d.metadata, d.published_at, li.percent, li.page_count, li.pages_read, li.last_position, li.status
       FROM library_items li JOIN documents d ON d.id = li.document_id
       WHERE li.user_id = ? AND li.status = 'reading' ORDER BY COALESCE(li.last_read_at, li.saved_at) DESC LIMIT 5`,
    )
    .all(userId) as ItemRow[];

  const top = reading[0];
  let resume: Workbench["resume"] = null;
  if (top) {
    const authors = (JSON.parse(top.metadata) as { authors?: unknown }).authors;
    const pos = top.last_position ? (JSON.parse(top.last_position) as { page?: number }) : null;
    const hl = db
      .prepare("SELECT anchor_json FROM annotations WHERE user_id = ? AND document_id = ? AND kind = 'highlight' AND anchor_json IS NOT NULL ORDER BY created_at DESC LIMIT 1")
      .get(userId, top.document_id) as { anchor_json: string } | undefined;
    const anchor = hl ? (JSON.parse(hl.anchor_json) as { quote?: string; page?: number }) : null;
    const year = top.published_at ? Number(top.published_at.slice(0, 4)) : NaN;
    resume = {
      documentId: top.document_id,
      title: top.title,
      authors: Array.isArray(authors) ? authors.filter((a): a is string => typeof a === "string") : [],
      year: Number.isFinite(year) ? year : null,
      percent: top.percent,
      pageCount: top.page_count,
      pagesRead: JSON.parse(top.pages_read) as number[],
      lastPage: pos?.page ?? null,
      lastHighlight: anchor?.quote ? { quote: anchor.quote, page: anchor.page ?? null } : null,
    };
  }

  const counts = { unread: 0, reading: 0, finished: 0 };
  for (const r of db.prepare("SELECT status, COUNT(*) AS n FROM library_items WHERE user_id = ? GROUP BY status").all(userId) as Array<{ status: keyof typeof counts; n: number }>) counts[r.status] = r.n;

  // Reading time per day: the last 7 days (today last), and the run of consecutive days up to today.
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const secondsByDay = new Map<string, number>();
  for (const r of db.prepare("SELECT date, seconds_read FROM reading_days WHERE user_id = ? AND date >= ?").all(userId, isoDay(today - 400 * DAY)) as Array<{ date: string; seconds_read: number }>) secondsByDay.set(r.date, r.seconds_read);
  const minutesPerDay = Array.from({ length: 7 }, (_, i) => {
    const date = isoDay(today - (6 - i) * DAY);
    return { date, minutes: Math.round((secondsByDay.get(date) ?? 0) / 60) };
  });
  // A day you have not read yet today does not break a streak that was alive yesterday.
  let streakDays = 0;
  for (let t = (secondsByDay.get(isoDay(today)) ?? 0) > 0 ? today : today - DAY; (secondsByDay.get(isoDay(t)) ?? 0) > 0; t -= DAY) streakDays++;

  // One older note per day, stable through the day: oldest-first among notes at least two weeks old.
  const old = db
    .prepare(
      `SELECT a.body_md, a.document_id, d.title FROM annotations a JOIN documents d ON d.id = a.document_id
       WHERE a.user_id = ? AND a.parent_id IS NULL AND a.body_md != '' AND a.created_at < ? ORDER BY a.created_at, a.rowid`,
    )
    .all(userId, new Date(now.getTime() - 14 * DAY).toISOString()) as Array<{ body_md: string; document_id: string; title: string }>;
  const pick = old.length ? old[Math.floor(today / DAY) % old.length] : undefined;

  return {
    resume,
    alsoOpen: reading.slice(1, 5).map((r) => ({ documentId: r.document_id, title: r.title, percent: r.percent })),
    counts,
    minutesPerDay,
    streakDays,
    olderNote: pick ? { body: pick.body_md, documentId: pick.document_id, title: pick.title } : null,
  };
}
