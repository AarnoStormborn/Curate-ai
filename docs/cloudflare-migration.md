# Moving Curate AI to Cloudflare

Target: one Next.js app (`packages/web`) on Workers through OpenNext. The old `frontend` and
`backend` packages are deleted (they are in git history).

| Today | On Cloudflare |
| --- | --- |
| Vite + React Router | Next.js App Router |
| Fastify | Hono, mounted at `app/api/[[...path]]` |
| better-sqlite3 | D1 (async; transactions become `batch()`) |
| sqlite-vec | Vectorize, one namespace per owner (`public` or user id) |
| Transformers.js MiniLM | Workers AI `bge-small-en-v1.5` (384 dims; re-embed, re-tune thresholds) |
| Files on disk | R2 |
| In-process job runner | Queues |
| Scheduled ingestion | Cron Triggers |
| worker_threads PDF text | `unpdf` in a Queue consumer (CPU limit needs Workers Paid) |
| Fastify rate limit | Workers Rate Limiting binding |
| LLM expand/rerank (pi SDK) | Dropped (no LLM features) |

## Phases
1. Scaffold, move the UI, D1 schema, auth, sources, library and reading progress.
2. Annotations, tags, links, collections, documents, privacy, export and account delete.
3. R2 uploads, Queues (URL import, PDF text), discovery.
4. Vectorize + Workers AI: indexing, search, graph, related, read next, tag suggestions.
5. Cron ingestion, seed, re-tune thresholds, delete old packages, deploy.

## Needs from the account owner
Cloudflare account on Workers Paid, `wrangler login`, Google OAuth credentials, a domain (optional).
Vectorize and Workers AI have no local emulation, so phase 4 needs the account for development.

## Status (2026-12-23)
Phases 1 to 5 are done apart from the deploy. `pnpm test` covers the API against a local D1 and
the UI in jsdom.

Notes:
- Uploads are capped at 25 MB (was 50) because a Worker has 128 MB of memory.
- arXiv calls are spaced per Worker instance; the job queue runs one message at a time.
- Feeds run every six hours, one queue message each; results are in `ingest_runs`.
- Rate limits (per minute, per user or address): sign-in 20, uploads/imports/discovery 30, other
  API calls 300. Cloudflare counts them per location, so they are approximate.
- Not carried over from the old backend: the CLI, the retrieval eval harness and its gold set.
- Search needs `wrangler login`, in development too.
- Vectorize applies writes with a delay of up to a few minutes.

## Deploy (uses the account; nothing below has been run)
1. Workers Paid plan.
2. `wrangler d1 create curate-ai`, put the id in `wrangler.jsonc`,
   then `wrangler d1 migrations apply curate-ai --remote`.
3. `wrangler r2 bucket create curate-ai-files` and `wrangler queues create curate-ai-jobs`.
4. `curate-ai-chunks` holds local development vectors: delete and recreate it (384 dims, cosine).
5. In `wrangler.jsonc` set `PUBLIC_URL`, `ADMIN_EMAILS`, `CONTACT_EMAIL`, `OPENALEX_MAILTO`;
   `wrangler secret put GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
6. `pnpm deploy`, then an admin calls `POST /api/ingest` with `{"mode":"seed"}` (or waits for the
   schedule) and `POST /api/admin/reindex` until it returns `queued: 0`.
