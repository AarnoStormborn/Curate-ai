# Curate AI — research hub

Save, read, annotate and connect papers, blog posts and discussions. Search and suggestions work by
meaning (embeddings); there are no LLM or chat features.

Stack: **Next.js** on **Cloudflare Workers** (OpenNext) · **Hono** API · **D1** with FTS5 · **R2** ·
**Queues** and Cron Triggers · **Vectorize** + **Workers AI** · pnpm workspace.

## Run locally

Needs Node 24+, pnpm and `wrangler login`: Workers AI and Vectorize have no local emulation.

```bash
pnpm install
cd packages/web
cp .dev.vars.example .dev.vars
pnpm exec wrangler vectorize create curate-ai-chunks --dimensions=384 --metric=cosine   # once
pnpm db:local
pnpm seed:local
pnpm dev                       # http://localhost:3000
```

Seeded documents become searchable by meaning after an admin calls `POST /api/admin/reindex`
until it returns `queued: 0`.

## Layout

| Path | What |
|---|---|
| `packages/web/src/app`, `views`, `components` | UI |
| `packages/web/src/server` | API, search, suggestions, feed ingestion |
| `packages/web/worker.ts` | Worker entry: requests, queue consumer, cron |
| `packages/web/migrations` | D1 schema |
| `packages/shared` | Zod schemas shared by UI and API |

Feeds are listed in `packages/web/src/server/feeds/config.ts` and fetched every six hours.
Similarity thresholds are measured by `packages/web/scripts/thresholds.mts`.

## Checks

```bash
pnpm typecheck
pnpm test
```

## Deploy

See [docs/cloudflare-migration.md](docs/cloudflare-migration.md). [docs/plan.md](docs/plan.md),
[docs/legacy.md](docs/legacy.md) and `docs/spec` describe earlier stacks and the product plan.

## License

MIT
