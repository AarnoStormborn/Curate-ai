import type { Ai, RateLimit, Queue, R2Bucket, VectorizeIndex } from "@cloudflare/workers-types";
import type { DB } from "./db.js";

/** Run a user's job, (re)index a document, or fetch a public feed. */
export type QueueMessage = { id: string } | { index: string } | { feed: string };

export interface Env {
  DB: DB;
  FILES: R2Bucket;
  JOBS: Queue<QueueMessage>;
  AI: Ai;
  VECTORS: VectorizeIndex;
  LIMIT_AUTH: RateLimit;
  LIMIT_EXPENSIVE: RateLimit;
  LIMIT_API: RateLimit;
  OPENALEX_MAILTO?: string;
  /** "true" runs jobs in the request process instead of the queue (`next dev` only). */
  JOBS_INLINE?: string;
  PUBLIC_URL: string;
  ADMIN_EMAILS: string;
  SIGNUP_ALLOWLIST: string;
  CONTACT_EMAIL: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  AUTH_DEV?: string;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
}

export type App = { Bindings: Env; Variables: { user: AuthUser | null } };
