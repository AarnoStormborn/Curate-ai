import { randomUUID } from "node:crypto";
import type { DiscoveryProvider } from "@curate-ai/shared";
import { get, run } from "./db.js";
import { importDiscovery } from "./discovery.js";
import type { Env } from "./env.js";
import { RuleError, UserFacingError } from "./errors.js";
import { extractText } from "./extract.js";
import { importUrl } from "./url-import.js";
import { requestIndex } from "./vectors.js";

export const MAX_ACTIVE_JOBS = 5;
const MAX_ATTEMPTS = 3;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

export interface JobPayloads {
  "import-url": { url: string; title?: string };
  "extract-text": { documentId: string };
  "import-discovery": { provider: DiscoveryProvider; externalId: string };
}

/** Jobs older than an hour are assumed lost and no longer count against the limit. */
export async function activeJobs(env: Env, userId: string): Promise<number> {
  return (await get<{ n: number }>(
    env.DB,
    "SELECT COUNT(*) AS n FROM jobs WHERE user_id = ? AND status IN ('queued','running') AND updated_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')",
    userId,
  ))!.n;
}

export async function enqueue<T extends keyof JobPayloads>(env: Env, type: T, userId: string, payload: JobPayloads[T]): Promise<string> {
  if ((await activeJobs(env, userId)) >= MAX_ACTIVE_JOBS) throw new RuleError("limit", "Too many imports are running.", "too_many_imports");
  const id = randomUUID();
  await run(env.DB, "DELETE FROM jobs WHERE user_id = ? AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')", userId);
  await run(env.DB, "INSERT INTO jobs (id, user_id, type, payload) VALUES (?, ?, ?, ?)", id, userId, type, JSON.stringify(payload));
  // `next dev` has no queue consumer, so local development runs the job in the same process.
  if (env.JOBS_INLINE === "true") void processJob(env, id);
  else {
    try {
      await env.JOBS.send({ id });
    } catch (e) {
      await run(env.DB, "DELETE FROM jobs WHERE id = ?", id);
      throw e;
    }
  }
  return id;
}

/** Run one queued job. A job still `running` here was interrupted (the Worker died) and is tried again. */
export async function processJob(env: Env, id: string): Promise<void> {
  const job = await get<{ user_id: string; type: keyof JobPayloads; payload: string; attempts: number }>(
    env.DB,
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ${NOW}
     WHERE id = ? AND status IN ('queued','running') RETURNING user_id, type, payload, attempts`,
    id,
  );
  if (!job) return;
  const finish = (status: "succeeded" | "failed", result: unknown, error: string | null) =>
    run(env.DB, `UPDATE jobs SET status = ?, result = ?, error = ?, updated_at = ${NOW} WHERE id = ?`, status, result == null ? null : JSON.stringify(result), error, id);
  try {
    if (job.attempts > MAX_ATTEMPTS) throw new UserFacingError("This could not be processed.");
    const p = JSON.parse(job.payload);
    const result =
      job.type === "import-url" ? await importUrl(env.DB, job.user_id, p)
      : job.type === "extract-text" ? await extractText(env, job.user_id, p.documentId)
      : await importDiscovery(env.DB, env.OPENALEX_MAILTO ?? "", job.user_id, p);
    if (!("status" in result && result.status === "duplicate")) await requestIndex(env, result.documentId);
    await finish("succeeded", result, null);
  } catch (e) {
    if (!(e instanceof UserFacingError)) console.error(`job ${id} (${job.type}) failed`, e);
    await finish("failed", null, e instanceof UserFacingError ? e.message : "Something went wrong. Please try again.");
  }
}
