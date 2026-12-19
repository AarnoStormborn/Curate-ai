import "dotenv/config";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const EnvSchema = z.object({
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_PATH: z.string().default("./data/curate.db"),
  EMBEDDING_MODEL: z.string().default("Xenova/all-MiniLM-L6-v2"),
  EMBEDDING_DIM: z.coerce.number().int().min(2).default(384),
  HF_CACHE: z.string().default("./data/hf-cache"),
  INGEST_SOURCES: z.string().default("arxiv,rss,reddit"),
  ARXIV_MAX_RESULTS: z.coerce.number().int().min(1).max(200).default(30),
  ARXIV_DAYS_LOOKBACK: z.coerce.number().int().min(1).default(7),
  FRONTEND_ORIGIN: z.string().default("http://localhost:5173"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  SOURCES_CONFIG: z.string().optional(),
  /** Seed the bundled corpus automatically when the index is empty (set false to disable). */
  AUTO_SEED: z.enum(["true", "false"]).default("true"),

  // Accounts and sign-in.
  /** Public origin users reach the app at (the OAuth redirect is PUBLIC_URL + /api/auth/google/callback). */
  PUBLIC_URL: z.string().default("http://localhost:5173"),
  GOOGLE_CLIENT_ID: z.string().default(""),
  GOOGLE_CLIENT_SECRET: z.string().default(""),
  /** Comma-separated emails that are admins (only honoured for verified emails). */
  ADMIN_EMAILS: z.string().default(""),
  /** Comma-separated emails allowed to create an account. Empty = open sign-up. */
  SIGNUP_ALLOWLIST: z.string().default(""),
  /** Set true when running behind a reverse proxy, so rate limits see the real client IP. */
  TRUST_PROXY: z.enum(["true", "false"]).default("false"),
  /** Most private documents one user may keep. */
  MAX_DOCS_PER_USER: z.coerce.number().int().min(1).default(500),
  /** Where uploaded files live. Relative paths resolve against the backend package. */
  /** Optional contact email sent to OpenAlex to join its faster "polite" pool. Never set by default. */
  OPENALEX_MAILTO: z.string().default(""),
  /** Shown in the privacy notice as the address for questions and takedown requests. */
  CONTACT_EMAIL: z.string().default(""),
  FILES_DIR: z.string().default("./data/files"),
  /** Largest single upload, in bytes (default 50 MB). */
  MAX_FILE_BYTES: z.coerce.number().int().min(1).default(50 * 1024 * 1024),
  /** Total upload storage one user may use, in bytes (default 250 MB). */
  USER_FILE_QUOTA_BYTES: z.coerce.number().int().min(0).default(250 * 1024 * 1024),
  SESSION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Enables POST /api/auth/dev-login. Refused unless the server is bound to a loopback address. */
  AUTH_DEV: z.enum(["true", "false"]).default("false"),

  // LLM reranking (pi SDK agent stage).
  RERANK_PROVIDER: z.string().default("opencode-go"),
  RERANK_MODEL: z.string().default("deepseek-v4-flash"),
  RERANK_API_KEY: z.string().default(""),
  /** Candidate pool handed to the reranker (final results = limit of it). */
  RERANK_TOP_N: z.coerce.number().int().min(1).max(100).default(25),
  RERANK_TIMEOUT_MS: z.coerce.number().int().min(1000).default(60_000),

  // LLM query expansion (pi SDK agent stage). Same provider defaults as rerank.
  EXPAND_API_KEY: z.string().default(""),
  EXPANSIONS_PER_QUERY: z.coerce.number().int().min(1).max(6).default(3),
  EXPAND_TIMEOUT_MS: z.coerce.number().int().min(1000).default(45_000),
});

export type Config = z.infer<typeof EnvSchema>;

/** Absolute path to the backend package root (works in src/, dist/, and tests). */
export function packageRoot(): string {
  return fileURLToPath(new URL("..", import.meta.url));
}

function toAbsolute(root: string, p: string): string {
  return resolve(root, p);
}

/**
 * Load configuration from the environment (plus dotenv `.env`).
 * Relative paths are resolved against the backend package root.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.parse(env);
  const root = packageRoot();
  return {
    ...parsed,
    DATABASE_PATH:
      parsed.DATABASE_PATH === ":memory:" ? ":memory:" : toAbsolute(root, parsed.DATABASE_PATH),
    HF_CACHE: toAbsolute(root, parsed.HF_CACHE),
    FILES_DIR: toAbsolute(root, parsed.FILES_DIR),
  };
}
