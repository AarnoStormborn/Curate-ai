import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Job, JobStatus } from "@curate-ai/shared";

/** An error whose message is safe to show to the user. Anything else is logged and replaced by a generic message. */
export class UserFacingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserFacingError";
  }
}

export type JobHandler = (payload: unknown, ctx: { userId: string | null; jobId: string }) => Promise<unknown>;

export interface JobRunner {
  enqueue(type: string, userId: string | null, payload: unknown): string;
  /** A job is visible only to the user who created it. */
  get(id: string, userId: string): Job | null;
  /** Queued plus running jobs for a user, for per-user limits. */
  countActive(userId: string): number;
  /** Resolve when nothing is queued or running. Used by tests and graceful shutdown. */
  idle(): Promise<void>;
  close(): Promise<void>;
}

interface Options {
  concurrency?: number;
  log?: (message: string, err?: unknown) => void;
}

const GENERIC_ERROR = "Something went wrong. Please try again.";

/**
 * A small durable queue on SQLite. Jobs survive a restart: anything left `running` when the process
 * died goes back to `queued`. One process, a few at a time, which is all a single-instance app needs.
 */
export function createJobRunner(
  db: Database.Database,
  handlers: Record<string, JobHandler>,
  options: Options = {},
): JobRunner {
  const concurrency = options.concurrency ?? 2;
  const log = options.log ?? ((m, e) => console.error(`[jobs] ${m}`, e ?? ""));
  const active = new Set<Promise<void>>();
  let closed = false;

  db.prepare("UPDATE jobs SET status = 'queued' WHERE status = 'running'").run();
  db.prepare("DELETE FROM jobs WHERE status IN ('succeeded','failed') AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')").run();

  const claim = db.prepare(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1)
     RETURNING id, user_id, type, payload`,
  );
  const finish = db.prepare(
    "UPDATE jobs SET status = ?, result = ?, error = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?",
  );

  async function run(row: { id: string; user_id: string | null; type: string; payload: string }): Promise<void> {
    const handler = handlers[row.type];
    try {
      if (!handler) throw new UserFacingError("This kind of job is not supported.");
      const result = await handler(JSON.parse(row.payload), { userId: row.user_id, jobId: row.id });
      finish.run("succeeded", JSON.stringify(result ?? null), null, row.id);
    } catch (err) {
      const safe = err instanceof UserFacingError ? err.message : GENERIC_ERROR;
      if (!(err instanceof UserFacingError)) log(`job ${row.id} (${row.type}) failed`, err);
      finish.run("failed", null, safe, row.id);
    }
  }

  function pump(): void {
    while (!closed && active.size < concurrency) {
      const row = claim.get() as { id: string; user_id: string | null; type: string; payload: string } | undefined;
      if (!row) return;
      const p: Promise<void> = run(row).finally(() => {
        active.delete(p);
        pump();
      });
      active.add(p);
    }
  }

  const hasQueued = db.prepare("SELECT 1 FROM jobs WHERE status = 'queued' LIMIT 1");
  // Pick up anything left over from before a restart.
  setImmediate(pump);

  return {
    enqueue(type, userId, payload) {
      const id = randomUUID();
      db.prepare("INSERT INTO jobs (id, user_id, type, payload) VALUES (?, ?, ?, ?)").run(id, userId, type, JSON.stringify(payload));
      setImmediate(pump);
      return id;
    },
    get(id, userId) {
      const r = db.prepare("SELECT * FROM jobs WHERE id = ? AND user_id = ?").get(id, userId) as
        | { id: string; type: string; status: JobStatus; result: string | null; error: string | null; created_at: string; updated_at: string }
        | undefined;
      return r
        ? { id: r.id, type: r.type, status: r.status, result: r.result ? JSON.parse(r.result) : null, error: r.error, createdAt: r.created_at, updatedAt: r.updated_at }
        : null;
    },
    countActive(userId) {
      return (db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND status IN ('queued','running')").get(userId) as { n: number }).n;
    },
    async idle() {
      pump();
      while (active.size > 0 || (!closed && hasQueued.get())) {
        await Promise.allSettled([...active]);
        pump();
      }
    },
    async close() {
      closed = true;
      await Promise.allSettled([...active]);
    },
  };
}
