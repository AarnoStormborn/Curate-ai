# Moving Curate AI to Cloudflare

Target: one Next.js app (`packages/web`) on Workers through OpenNext. The old `frontend` and
`backend` packages stay until `web` reaches parity, then they are deleted.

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
Phases 1 to 4 are done. `pnpm --filter @curate-ai/web test` covers the API against a local D1;
`db:local`, `seed:local`, `dev` run the app. Put `AUTH_DEV=true` and `JOBS_INLINE=true` in
`packages/web/.dev.vars` (`next dev` has no queue consumer).

Still open:
- Component tests were not carried over from `frontend` (only `lib` tests).
- Rate limiting (required before deploy).
- Uploads are capped at 25 MB (was 50) because a Worker has 128 MB of memory.
- arXiv calls are spaced per Worker instance; the job queue runs one at a time.
- Before deploy: `wrangler queues create curate-ai-jobs`, create the R2 bucket and D1 database,
  set `OPENALEX_MAILTO` and `PUBLIC_URL`.
- Search needs `wrangler login`, in development too. The `curate-ai-chunks` index holds local
  development vectors: delete and recreate it (384 dims, cosine) before the first deploy.
- After a deploy or seed, an admin calls `POST /api/admin/reindex` until it returns `queued: 0`.
- Vectorize applies writes with a delay of up to a few minutes.
