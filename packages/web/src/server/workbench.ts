import type { Workbench } from "@curate-ai/shared";
import { all, get, type DB } from "./db.js";

const DAY = 86_400_000;
const isoDay = (t: number): string => new Date(t).toISOString().slice(0, 10);

interface ItemRow {
  document_id: string; title: string; metadata: string; published_at: string | null; percent: number | null;
  page_count: number | null; pages_read: string; last_position: string | null; status: "unread" | "reading" | "finished";
}

/** The desk: what to pick up, how the week went, and an older note to revisit. All of it is the viewer's own data. */
export async function buildWorkbench(db: DB, userId: string, now = new Date()): Promise<Workbench> {
  const reading = await all<ItemRow>(
    db,
    `SELECT li.document_id, d.title, d.metadata, d.published_at, li.percent, li.page_count, li.pages_read, li.last_position, li.status
       FROM library_items li JOIN documents d ON d.id = li.document_id
       WHERE li.user_id = ? AND li.status = 'reading' ORDER BY COALESCE(li.last_read_at, li.saved_at) DESC LIMIT 5`,
    userId,
  );

  const top = reading[0];
  let resume: Workbench["resume"] = null;
  if (top) {
    const authors = (JSON.parse(top.metadata) as { authors?: unknown }).authors;
    const pos = top.last_position ? (JSON.parse(top.last_position) as { page?: number }) : null;
    const hl = await get<{ anchor_json: string }>(db, "SELECT anchor_json FROM annotations WHERE user_id = ? AND document_id = ? AND kind = 'highlight' AND anchor_json IS NOT NULL ORDER BY created_at DESC LIMIT 1", userId, top.document_id);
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
  for (const r of await all<{ status: keyof typeof counts; n: number }>(db, "SELECT status, COUNT(*) AS n FROM library_items WHERE user_id = ? GROUP BY status", userId)) counts[r.status] = r.n;

  // Reading time per day: the last 7 days (today last), and the run of consecutive days up to today.
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const secondsByDay = new Map<string, number>();
  for (const r of await all<{ date: string; seconds_read: number }>(db, "SELECT date, seconds_read FROM reading_days WHERE user_id = ? AND date >= ?", userId, isoDay(today - 400 * DAY))) secondsByDay.set(r.date, r.seconds_read);
  const minutesPerDay = Array.from({ length: 7 }, (_, i) => {
    const date = isoDay(today - (6 - i) * DAY);
    return { date, minutes: Math.round((secondsByDay.get(date) ?? 0) / 60) };
  });
  // A day you have not read yet today does not break a streak that was alive yesterday.
  let streakDays = 0;
  for (let t = (secondsByDay.get(isoDay(today)) ?? 0) > 0 ? today : today - DAY; (secondsByDay.get(isoDay(t)) ?? 0) > 0; t -= DAY) streakDays++;

  // One older note per day, stable through the day: oldest-first among notes at least two weeks old.
  const old = await all<{ body_md: string; document_id: string; title: string }>(
    db,
    `SELECT a.body_md, a.document_id, d.title FROM annotations a JOIN documents d ON d.id = a.document_id
       WHERE a.user_id = ? AND a.parent_id IS NULL AND a.body_md != '' AND a.created_at < ? ORDER BY a.created_at, a.rowid`,
    userId, new Date(now.getTime() - 14 * DAY).toISOString(),
  );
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
