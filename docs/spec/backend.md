# Curate AI: backend requirements, Phase 1

A research hub for students and researchers: find sources, read them with tracked progress, take notes, and see them as a graph. Phase 2 (personal knowledge base) is out of scope; section 4 says how it is left open.

## 1. Architecture

Keep a single deployable: Fastify + TypeScript + SQLite (FTS5, sqlite-vec) + local embeddings, one disk volume, one instance. Move to Postgres + pgvector only when a second instance or heavy write load requires it. Keep all SQL behind `db/` repositories.

| Current code | Action |
|---|---|
| Monorepo, shared Zod schemas, Docker | Keep |
| Embedder, chunker, hybrid/RRF, vector search, eval harness | Keep; add visibility filtering |
| `bm25.ts` `toFtsQuery` | **Fix** (below) |
| LLM rerank/expand | Not part of the product (decision: no LLM features, see section 13). Code stays for offline evaluation only |
| arXiv/RSS/Reddit ingestion, seed | Keep as operator jobs filling the public corpus; `AUTO_SEED=false` in production |
| `documents` table and repo | Rebuild (section 4); every read takes a viewer id |
| `POST/DELETE /api/documents`, `POST /api/ingest` | **Unauthenticated today.** Require auth; ingest becomes admin-only. Do this before any deployment |

**BM25 fix.** Every token is currently ANDed, so natural-language questions get no keyword hits. Drop stopwords and OR the remaining quoted terms, letting BM25 rank. Keep quoted user phrases as phrases. Verify with the eval harness, adding natural-language queries to the gold set.

**Background work.** A `jobs` table and an in-process worker handle fetching, text extraction, embedding and edge building. Requests return `202` with a job id.

## 2. Auth

**Recommendation: Google sign-in only** (OIDC authorization code + PKCE, via a maintained library such as `arctic` or `openid-client`). No passwords, reset flow or mail service. Email magic link is the alternative for users without Google, but needs an email provider; it can be added later through `identities`.

- Identify users by (`provider`, `sub`), never by email alone. Request only `openid email profile`.
- Server-side session: random 256-bit token in an `HttpOnly; Secure; SameSite=Lax` cookie, only its hash stored, 30-day sliding expiry.
- Mutations require a matching `Origin` header (CSRF). Serve UI and API from one origin; restrict CORS.
- Local development and tests: a dev-login route that is registered only when `AUTH_DEV=true` and the server is bound to localhost.
- Admins: allowlist of emails in env, checked only when the provider reports the email verified.

## 3. Per-user isolation

- `documents.owner_id NULL` means public: metadata imported by the server from trusted scholarly APIs or operator feeds. Users cannot edit it.
- Anything from a user URL, upload or manual entry is private (`owner_id = user`), even if another user added the same URL. No cross-user dedup of private content.
- Visibility rule, implemented once: `owner_id IS NULL OR owner_id = :viewer`. Apply it to FTS, vector, lists, detail, files, graph and LLM candidates.
- sqlite-vec picks the top k before joins filter. Give `chunks_vec` a partition key `scope` (`public` or user id), query both scopes and merge.
- All other user tables carry `user_id`. Another user's resource returns `404`.
- Required test: two users, every endpoint, no leakage. Built: `tests/isolation.test.ts` covers search in all three modes, list, detail, delete, stats, duplicate URLs, account deletion and export, plus a vector-starvation case.
- As built: `chunks_vec` has partition key `scope`; a search queries `public` plus the viewer's id and merges. BM25 applies the rule in the same SQL as the match, so a limit can never be consumed by other users' rows. `/api/stats` counts the public corpus only.
- Everything a user adds through `POST /api/documents` is private and stored as `manual`, whatever it claims. Admins add public content only through `/api/ingest`. A user may keep `MAX_DOCS_PER_USER` (500) private documents.
- Deleting an account deletes its documents through the repository, because FTS and vector rows are not covered by foreign-key cascades.

## 4. Data model

Ids are UUID text; times are ISO 8601 UTC; `*` marks a unique constraint. Delete of a user cascades to their rows and files.

| Table | Columns |
|---|---|
| `users` | id, email, name, avatar_url, created_at |
| `identities` | user_id, provider, subject; *(provider, subject) |
| `sessions` | token_hash*, user_id, expires_at |
| `documents` | seq INTEGER PK, id*, owner_id?, kind (paper, article, webpage, post, other), origin (arxiv, openalex, rss, reddit, url, upload, manual, seed), title, abstract, content, url, canonical_url, doi, arxiv_id, authors_json, venue, published_at, license, oa_status, pdf_url, access (open, paywalled, unknown), source_id?, metadata, created_at; *(coalesce(owner_id,''), canonical_url) |
| `document_chunks` | id, document_id, chunk_index, page?, content |
| `documents_fts`, `chunks_vec` | indexes; FTS rowid = `documents.seq`, so VACUUM cannot renumber it |
| `library_items` | id, user_id, document_id, saved_at, status, status_manual, percent, last_position_json, pages_read_json, page_count, seconds_read, started_at, finished_at, last_read_at; *(user_id, document_id) |
| `reading_days` | user_id, date, seconds_read; *(user_id, date), updated by the progress heartbeat |
| `files` | id, user_id, document_id, sha256, bytes, mime, storage_key, created_at |
| `annotations` | id, user_id, document_id, file_id?, parent_id?, kind, color, body_md, anchor_json, created_at, updated_at |
| `tags`, `taggings` | tags(id, user_id, name; *(user_id, name)); taggings(tag_id, target_type, target_id) |
| `collections`, `collection_items` | user-named reading lists |
| `links` | id, user_id, from_type, from_id, to_type, to_id, label (user-made edges) |
| `sources` | id, user_id, name, homepage_url, type (journal, database, newsletter, other), is_paid, access_via (personal, institution, none), proxy_prefix?, cost_amount?, cost_currency?, billing_period?, renews_on?, notes |
| `document_relations` | from_document_id, type (cites), external_ref, to_document_id? |
| `similar_edges` | user_id, document_a, document_b, score |
| `jobs`, `usage_counters`, `ingest_runs` | background work, quotas, existing audit |

Migration numbering as built: v1 retrieval schema, v2 accounts (`users`, `identities`, `sessions`), v3 ownership (below). The v3 migration rebuilds `documents` (the `source_type` CHECK and global `url UNIQUE` must go), maps existing rows to public, and reindexes both indexes. Add only forward migrations.

**Phase 2 readiness:** annotations have stable ids and Markdown bodies; `links` and `taggings` are polymorphic, so a future `kb_pages` type attaches without changing existing tables.

## 5. Progress and notes (frontend contract)

**Progress** is one record per user per document (`library_items`). Opening or annotating a document creates it.

- `status`: `unread` | `reading` | `finished`. First reading event moves `unread` to `reading`. It becomes `finished` when `percent >= 90`, or when the user sets it. A manual choice sets `status_manual` and is never overridden automatically.
- `percent`: integer 0-100, computed by the server, never decreases from reading events. PDF: distinct pages read / page count. HTML/text: furthest scroll fraction. A page counts after it has been at least half visible for 5 seconds. Link-only items have no percent (`null`); status is manual.
- `lastPosition`: `{page, offset}` (PDF, page from 1, offset 0..1 within page) or `{scroll}` (0..1). This is where the reader resumes; it may move backward.
- `secondsRead`: active time (tab visible, input within 2 minutes).
- Client sends a heartbeat every 15 seconds and on close: `{position, pagesRead[], pageCount?, secondsDelta (0..30)}`. Page sets are merged, so retries are safe except for seconds; a client `eventId` deduplicates them.
- "Reset progress" clears percent, pages, position and status, not notes.

**Notes** are `annotations`, private to their author:

- `kind`: `highlight` (anchor required, body optional), `note` (body required; anchor optional, none without a `parent_id` means a whole-document note), `bookmark` (anchor required, no body).
- Anchor, PDF: `{type:"pdf", page, quote, prefix, suffix, rects:[{x,y,w,h}]}` with rects normalized 0..1 to the page. HTML/text: `{type:"text", quote, prefix, suffix, start, end}`. Quote plus context re-locates the anchor if the file changes; if it cannot, show it as "unanchored", never delete it.
- Comments on a highlight: the first is the highlight's `body_md`; later ones are `note` rows with `parent_id` set to it and no anchor of their own. Deleting the highlight deletes them.
- `color`: yellow, green, blue, pink. `body_md`: up to 20,000 characters, sanitized on render. Tags optional.

## 6. API

All under `/api`, JSON, Zod schemas in `packages/shared`, cursor pagination (`?cursor=&limit=`), errors `{error, details?}`. Everything except health and auth requires a session.

| Area | Endpoints |
|---|---|
| Auth | `GET /auth/google`, `GET /auth/google/callback`, `POST /auth/logout`, `GET/DELETE /me`, `GET /me/export` |
| Search | `GET /search?q=&scope=all\|library\|public&mode=&kind=&from=&to=` ; `GET /discover?q=` (live external results); `POST /discover/import {provider, externalId}` |
| Documents | `GET /documents`, `GET/PATCH/DELETE /documents/:id` (writes: own only), `POST /documents` (manual), `POST /documents/url {url}`, `POST /documents/upload`, `POST /documents/:id/file` |
| Reading | `GET /documents/:id/reader` (returns `{mode: pdf\|text\|external, pdfUrl?, fileId?, lastPosition}`), `GET /files/:id` (owner only, range requests) |
| Library | `GET /library?status=&tag=&sort=`, `PUT/DELETE /library/:documentId`, `PATCH /library/:documentId` (status), `POST /library/:documentId/progress`, `POST /library/:documentId/reset` |
| Notes | `GET /documents/:id/annotations`, `POST /annotations`, `PATCH/DELETE /annotations/:id`, `GET /annotations?q=&tag=` (own private FTS index) |
| Organize | CRUD `/tags`, `/collections`, `/links`, `/sources` |
| Graph | `GET /graph?scope=read\|library&types=&center=&depth=` returns `{nodes:[{id,type,label,status?,percent?}], edges:[{source,target,type,weight}]}` |
| Dashboard | `GET /workbench` (continue reading, recent notes, counts, upcoming renewals) |
| Jobs/admin | `GET /jobs/:id`, `POST /admin/ingest`, `GET /admin/ingest-runs`, `GET /health` |

Removing from library keeps annotations. Deleting a private document removes its file and notes, after UI confirmation. Rate-limit per user, and per IP on auth.

## 7. Finding sources and ingesting URLs

**External discovery:** OpenAlex for cross-discipline metadata, citations and open-access locations; arXiv API for preprints. OpenAlex needs an API key and has a free daily allowance (about $1/day with a key, per its docs; confirm before launch), so cache responses and batch lookups. The arXiv API allows one request per 3 seconds over one connection, so use a single global queue. Semantic Scholar and Unpaywall are optional later additions.

**URL ingestion:** recognize DOI and arXiv links first and resolve them through the APIs. Otherwise fetch the page, extract title and readable text (Readability), chunk and embed. A fetch that is blocked, paywalled or needs JavaScript still saves a link-only item the user can title and annotate. No headless browser in Phase 1.

**SSRF protection**, one `safeFetch` used for every user-influenced URL, including existing RSS and `pdf_url` fetches of that origin:

1. `http`/`https` only, ports 80/443, no userinfo in the URL.
2. Resolve DNS and reject if any address is not public unicast: loopback, private, link-local (including `169.254.169.254`), CGNAT, multicast, reserved, and IPv4-mapped/NAT64 IPv6 forms.
3. Pin the connection to the validated address (custom lookup), which prevents DNS rebinding.
4. Follow at most 5 redirects manually, re-checking each.
5. Timeouts (5s connect, 20s total), size caps after decompression (5 MB HTML, 50 MB PDF), content-type and magic-byte checks.
6. Send no cookies or credentials; do not return raw responses or internal error detail to the client.
7. Never render fetched HTML as is; store extracted text or sanitized HTML. Parse PDFs in a worker with memory and time limits.

**As built (milestone 2, first slice):**
- `net/safe-fetch.ts` implements the seven rules above, except the PDF worker (no server-side PDF parsing yet). Address checks are in `net/ip.ts`; the fetcher resolves DNS itself, refuses a host if any record is non-public, connects to the address it validated, and re-checks every redirect. Tests cover the address table, redirects to internal hosts, a gzip bomb, stalls, pinning and generic error messages, using a local server with the guard relaxed.
- `POST /api/documents/url {url, title?}` returns `202 {jobId}`; `GET /api/jobs/:id` reports `queued | running | succeeded | failed` and a result or a user-safe error. Jobs live in SQLite, survive a restart (running jobs return to the queue), run two at a time, and a user may have 5 active. A job is visible only to its creator.
- Result states: `indexed` (readable text, searchable), `link_only` (reason `pdf`, `no_text`, `blocked` for 401/402/403/429/451, or `arxiv_lookup_failed`), `duplicate`. Not-allowed addresses, odd ports, 404s, timeouts and network errors fail the job and save nothing.
- arXiv links (abs, pdf, `arXiv:` forms, versions) resolve through the arXiv API with a global gate of one call per 3 seconds. Only title, abstract and authors are stored; the PDF is never fetched. DOIs are recognised and stored in metadata, then the page is fetched like any link. Crossref/OpenAlex lookups for DOIs are part of the discovery slice.
- Pages are reduced to plain text with Readability; HTML is never stored.
- A user's own source (matched on the homepage host or a subdomain) is attached to imports via `documents.source_id`.
- `GET/POST/PATCH/DELETE /api/sources`: name, homepage, type, paid flag, access route, proxy prefix (https only), cost, currency, billing period, renewal date, notes. Unknown fields are rejected, so no `password` can be posted, and notes that look like `password: ...`, `token = ...` are refused. Capped at 200 per user.
- Milestone 2 is complete: discovery (below) and manual source choice (`PATCH /api/documents/:id`, see the completion notes).

### As built: milestone 3 (reading), first slice

- **Files.** `FileStore` interface (`src/storage/file-store.ts`) with a local-disk implementation; keys are `<userId>/<uuid>`, validated so nothing escapes the root. Uploads stream to a temp file, are checked for `%PDF-` magic bytes and size, then renamed into place; any failure leaves nothing behind. Config: `FILES_DIR`, `MAX_FILE_BYTES` (50 MB), `USER_FILE_QUOTA_BYTES` (250 MB, lower than the 1 GB first drafted).
- **Endpoints.** `POST /api/documents/upload` (title field optional, sent before the file), `POST /api/documents/:id/file` (attach to your own link-only document, once), `GET /api/files/:id` (owner only, `Range` support, `nosniff`, sandbox CSP, private cache), `DELETE /api/files/:id`, `GET /api/me/usage`, `GET /api/documents/:id/reader` (`pdf` from own upload or arXiv, `text`, or `external`, plus resume position). Same file twice for one user returns 409; different users never share blobs. Uploaded PDFs are searchable by title at once and by their text shortly after (see the completion notes).
- **Library.** Migration v5: `files`, `library_items`, `reading_days`, `progress_events`. `GET/PUT/PATCH/DELETE /api/library...`, `POST /api/library/:id/progress` (heartbeat) and `/reset`. Percent never decreases; first event moves unread to reading; 90% finishes; a manual status sticks; link-only items have no percent; time counts once per `eventId`.
- Deleting a document or an account removes the file blobs after the rows.

### As built: milestone 4 (notes), first slice

- **Annotations** (migration v6): `highlight` (anchor required, text optional), `note` (text required, anchor optional), `bookmark` (anchor, no text), and one level of replies (`parentId`, a note with no anchor under a highlight or note on the same document). Deleting a parent deletes its replies. Kind and anchor never change; text and colour can.
- **Endpoints:** `GET /api/documents/:id/annotations` (ordered by page, replies under their parent), `GET /api/annotations?q=&documentId=&kind=&limit=&offset=` (ranked full-text search over note text and highlighted quotes, or newest first), `POST/GET/PATCH/DELETE /api/annotations[/:id]`.
- **Privacy:** every query is scoped to the author; other people's annotations are 404. Annotating needs a document you can see. The search index (`annotations_fts`, stemmed) is kept in step by SQL triggers, so edits, deletes, cascades from document or account deletion, and removal never leave stale entries. Included in the data export. Limit 5,000 per user, 120 writes/min.
- **Still to do in milestone 4:** tag filters on note search. (Tags, links and collections are built; see below.)


## 8. PDFs and licensing

- **arXiv:** its API terms prohibit hosting e-prints unless the license permits. The reader loads the PDF in the browser directly from `arxiv.org` (it currently sends `access-control-allow-origin: *`), linking the abstract page. No server proxy or cache. The server may extract text for search; whether it may keep that full text is an open decision, so default to metadata and abstract only.
- **Other open access:** load from the publisher URL if CORS allows; otherwise `mode: external` (open in a new tab) and offer upload. Cache server-side only for licenses that allow redistribution (for example CC BY, CC0), recording the license.
- **Uploads:** private to the uploader, never shared or deduplicated across users, 50 MB per file, per-user quota (1 GB suggested). Stored outside the web root by generated key; served only through `GET /files/:id` with `nosniff`. Show a "you have the right to store this" notice and keep a takedown contact.
- Never bypass paywalls or use shadow libraries.
- Scanned PDFs without text are readable but not searchable or highlightable (no OCR in Phase 1).

## 9. Paid sources

`sources` records what the user pays for or can access: name, homepage, cost, renewal date, access route. **No third-party usernames, passwords, cookies or tokens are accepted or stored**, and free-text notes carry a warning. The user signs in on the provider's site in their own browser; the app only links out, optionally prefixing an institution's library proxy URL (validated `https`, used only client-side). The server never fetches behind a login. To read in-app, the user uploads a PDF they downloaded themselves. Documents link to a source by domain match or manual choice.

## 10. Graph edges

"Read" means status `reading` or `finished`. Nodes: documents, plus optional author and tag nodes. Edges are limited to documents visible to the viewer.

| Edge | Derivation | Weight |
|---|---|---|
| `cites` | OpenAlex referenced works matched by id/DOI to in-scope documents | 1 |
| `similar` | cosine of mean chunk embeddings; top 5 per document above a threshold (start 0.6, tune) | cosine |
| `author` | shared author id (name match only within one provider) | count |
| `tag` | shared user tag | count |
| `link` | user-created | 1 |

Store only `cites` and `similar`; compute the rest per request. Recompute a document's edges by job when it enters the library or its content changes. Cap responses at 300 nodes and drop weakest edges first.

## 11. Milestones

1. **Secure base:** auth, sessions, migration v2, visibility rule, lock down write routes, BM25 fix. Exit: isolation tests and eval pass.
2. **Sources:** `safeFetch` and its tests, URL/upload/manual add, jobs, discovery and import, paid sources.
3. **Reading:** reader endpoint, files, library, progress.
4. **Notes:** annotations, tags, collections, note search.
5. **Graph and workbench:** edges, graph and dashboard endpoints.
6. **Launch:** quotas, rate limits, export and account deletion, backups (SQLite plus files), privacy notice.

**Built so far in milestone 1:** auth and sessions, ownership and the visibility rule (migration v3), locked write routes, BM25 fix, and rate limits on sign-in (20/min per IP), search (120/min) and document writes (30/min). Set `TRUST_PROXY=true` behind a reverse proxy so limits see client IPs. Rate limits are in memory per process, fine for the single-instance deployment this spec assumes.

**BM25 fix, as built:** queries drop stopwords and OR the remaining terms (at most 12) instead of AND-ing every word. On the bundled gold set BM25-only recall@10 went from 0.481 to 1.000 and MRR from 0.481 to 0.972; hybrid MRR 0.975 to 0.981. The set is small (27 queries), so re-check on real data.

## 12. Open decisions

1. Google only (recommended), or magic link too at launch?
2. Open sign-up or invite/allowlist at first? (Recommended: allowlist, to bound cost.)
3. Keep extracted arXiv full text for search? Needs a terms/legal check; default is abstract only.
4. Hosting target (needs a persistent disk) and upload quota.
5. ~~LLM rerank/expand quota~~ Resolved: no LLM features. AI means semantic search and recommendations (section 13).
6. Keep Reddit and RSS in the public corpus for a research audience?
7. Will the product be commercial? This affects content licenses and API terms.

## 13. Semantic search and recommendations (no LLM)

"AI" in this product means embeddings and ranking, run locally with the existing model (`all-MiniLM-L6-v2`, 384 dimensions). There are no per-request model fees and no text leaves the server. No chat, summaries or generated text.

**Vectors.** `document_vectors(document_id, vector)`: the mean of a document's chunk vectors, normalised. `annotation_vectors(annotation_id, user_id, vector)` for notes and highlight quotes, private to their author. Both are built by the background job that already embeds chunks. Changing the embedding model means re-embedding everything, so record the model name next to each vector.

**Features**
| Feature | Method | Endpoint |
|---|---|---|
| Search by meaning | Existing hybrid (BM25 + vector + RRF) over documents; same for the user's own notes | `GET /search?scope=notes` |
| Related papers | Nearest neighbours of the document vector among public documents and the viewer's own | `GET /documents/:id/related` |
| Read next | Score each unread library item by cosine to the viewer's *interest vector* (below), plus a small boost for recently added | `GET /recommendations/next` |
| New to you | For a search result, the highest cosine to any library document: above 0.60 "familiar", below 0.35 "new territory" (re-centred on the seed set, where pairwise cosine peaks near 0.68 with a median near 0.35; re-measure on real libraries). Compares similarity only, so it cannot say what is new | field `novelty` on search results |
| Suggested tags | Vote among the viewer's most similar tagged documents; show tags with at least two votes | `GET /documents/:id/tag-suggestions` |

**Interest vector.** Weighted mean of the viewer's document vectors: finished and highlighted papers count most, started papers less, saved-only least; each weight decays with a 60-day half-life. Computed on demand per user (a few hundred vectors at most), or cached and invalidated when progress or annotations change.

**Explanations are required.** Every recommendation returns `because: [{documentId, title}]`, the two or three library items that contributed most, so the UI can say "similar to papers you highlighted". If nothing is close enough, return no recommendation instead of a weak one.

**Privacy and isolation.** Interest vectors and note vectors are per user and never used for anyone else's results. Public documents are compared against the viewer's library inside the same visibility rule as everything else (section 3). No cross-user "people also read".

**Cold start.** With fewer than 3 library items, hide read next and novelty; related papers and tag suggestions still work for any document.

**Quality.** Extend the evaluation harness with a gold set for related-paper pairs and track recall and MRR as for search. Compare the current model with a scientific-paper model before launch; do not switch without re-running the numbers.

**Cost.** Embedding runs on our own CPU. Cap library size and uploaded text length per user so a bulk upload cannot saturate the job queue.

### API contract with the app (reconciled)

The app parses every response with the schemas in `packages/shared/src/schemas.ts`, so those are the contract; `tests/contract.test.ts` feeds real backend responses through them. Single objects are returned as the object itself (sources, annotations); lists are wrapped (`{sources}`, `{annotations}`, `{items}`). `GET /documents/:id/reader` returns `{document, mode, pdfUrl?, fileId?, text?, lastPosition, pagesRead, percent, status}` (uploads use a same-origin `pdfUrl`). `GET /jobs/:id` returns `{id, status: queued|running|done|failed, documentId?, error?, result?}`. The backend's stricter write schemas keep their own names (`SourceWrite`, `AnnotationWrite`, `SourceRecord`, `LibraryEntry`, `JobState`).

**Called by the app but not built yet:** `GET /workbench`, `GET /graph`, `POST /links`, `GET /documents/:id/related`, `GET /recommendations/next`, `GET /documents/:id/tag-suggestions`, `POST /documents/:id/tags`, and note search as `GET /search?scope=notes` (the backend has `GET /annotations?q=`; the app expects `{results:[{annotationId, documentId, title, page, quote, text}]}`). Milestones 4 (tags, links) and 5 (graph, workbench, recommendations).

### As built: milestones 4-5 (organize, graph, workbench, suggestions)

Migration v7 adds `tags`, `taggings`, `links` and a `document_vectors` cache. Polymorphic rows are removed by triggers when a document is deleted; vectors are dropped when a document's chunks change.

- **Tags** (yours alone, even on public documents; same name in any case is one tag; 40 characters, 200 per user, 30 per document): `GET /tags`, `GET/POST /documents/:id/tags`, `DELETE /documents/:id/tags/:tagId`, `PATCH/DELETE /tags/:id`; `GET /library?tag=`.
- **Links** between two documents you can see (same either direction, no self-links, 2,000 per user): `POST/GET /links`, `DELETE /links/:id`.
- **Graph** `GET /graph?scope=library|read&types=similar,tag,author,link&center=&depth=1..4`: nodes are your library (up to 300, newest first; an unsaved centre document is added), edges are computed per request: `similar` (cosine of document vectors, top 5 each, at least 0.6), `tag` and `author` (shared, groups over 30 ignored), `link`. Strongest 1,500 edges kept. `cites` edges wait for OpenAlex data. Nothing from other users is ever read.
- **Workbench** `GET /workbench`: resume card (latest paper in progress with its last highlight), up to four others, counts, minutes for the last 7 days, reading streak (a day not yet read does not break it), and one note from over two weeks ago (stable through the day).
- **Suggestions** (embeddings only): `GET /documents/:id/related` (public plus your own, at least 0.5), `GET /recommendations/next` (unread library paper nearest your weighted interest, with `because`; nothing under 3 library papers or when no explanation exists), `GET /documents/:id/tag-suggestions` (tags with at least two votes among your 10 most similar tagged papers), and `novelty` on search results for signed-in users with 3+ library papers.
- **Note search** `GET /search?scope=notes&q=` returns `{results:[{annotationId, documentId, title, page, quote, text}]}` from the private annotation index (keyword match; no note embeddings yet).
- Still to do: collections, `cites` edges and OpenAlex/arXiv discovery, backups and the privacy notice (milestone 6).

### As built: discovery (milestone 2)

- **Search** `GET /api/discover?q=&provider=openalex|arxiv&limit=` (signed in; 2-200 characters; up to 20 per provider; 30/min). OpenAlex and arXiv are asked in parallel. One provider failing still shows the other's results with `errors: [{provider, message}]`; both failing is a 502. A paper in both appears once, as the OpenAlex record (it has citations and references). Each result carries `savedDocumentId` when you already imported it. arXiv queries are reduced to plain words (`all:a AND all:b`), so they cannot carry arXiv query syntax.
- **Import** `POST /api/discover/import {provider, externalId}` returns 202 `{jobId}`; poll `/api/jobs/:id` as with add-by-link. The record is fetched again by id from the provider and never taken from the client, ids are validated per provider, and the body rejects any other field. OpenAlex imports store title, abstract, authors, DOI, a freely available PDF link and the list of works it cites; a paper with no abstract is saved as a link and opens externally. arXiv imports go through the existing link importer. Duplicates return your existing copy.
- **Cache** (migration v8): successful provider answers are kept for 24 hours (a single work for 7 days) in `external_cache`, shared between users because it is public data, keyed by a hash so searches are not stored readable, capped at 5,000 entries. Failures are never cached.
- **Graph** now has `cites` edges: from a paper to each paper it cites, when both are in the graph.
- **Privacy:** only the search words go to OpenAlex and arXiv, with no user identity, session or email. `OPENALEX_MAILTO` is an optional operator contact address for OpenAlex's faster pool and is unset by default. The privacy notice should say that search words are sent to those two services.
- **Limits:** 5 import jobs in flight per user, the existing 500 documents per user, arXiv calls spaced 3 seconds apart.

### As built: collections (milestone 4)

Migration v9: `collections` and `collection_items`. Private to their owner; deleting a collection keeps its papers, and deleting a paper (or the account) removes it from every collection.

- `GET/POST /api/collections`; `GET/PATCH/DELETE /api/collections/:id` (the detail includes the papers in order with your reading status and percent, and the list shows `count` and `finished`). Names are unique per user ignoring case; 80 characters; description 500; 100 collections per user.
- `POST /api/collections/:id/items {documentId}` adds at the end (any paper you can see; adding twice is harmless; 500 per collection), `DELETE /api/collections/:id/items/:documentId` removes and closes the gap, `PUT /api/collections/:id/order {documentIds}` reorders and must list every item exactly once.
- `GET /api/documents/:id/collections` lists which of your collections hold a paper; `GET /api/library?collection=<id>` filters the library. Included in the data export.

### As built: completion and running in Docker

- **Edit a document** `PATCH /api/documents/:id {title?, sourceId?}` (own documents only, strict fields): rename it, or choose which of your sources it came from (`null` clears it). The keyword index is rewritten with the row, so search follows the new title.
- **Search cache** no longer keeps stale rows: rows are re-read on every search and the in-memory map is capped at 2,000.
- **Privacy notice** `GET /api/privacy` returns `{version, text}`; set `CONTACT_EMAIL` for the contact and takedown address.
- **Health** `GET /api/health` now checks the database and returns 503 if it cannot answer; the container health check uses it.
- **Backups** `backup <folder> [--keep=7]` writes a timestamped folder with a consistent database copy (SQLite online backup, safe while running), the uploaded files and a restore note, then prunes beyond `--keep`. It refuses a folder inside the files folder. Copy the folder off the machine too; a backup on the same disk is not a backup.
- **Local testing** `dev-session <email>` prints a session cookie for curl; needs `AUTH_DEV=true` and is never reachable in the server itself unless that is set on loopback.
- **Docker** `docker compose up -d backend` builds and runs the API on `127.0.0.1:4000` as a non-root user, data in the `curate-data` volume (database, files, model cache) and backups in `curate-backups`. First start seeds the public corpus. Set `PUBLIC_URL`, the Google values, `ADMIN_EMAILS` and `TRUST_PROXY` (behind a proxy) in the environment. Restore: stop the container, put `curate.db` and `files/` from a backup folder back in the data volume, start it.
- **PDF text** After an upload (or an attach) a background job reads the PDF's text and indexes it for keyword and meaning search, visible only to the owner. The parser (`unpdf`) runs in a worker thread with a 384 MB memory ceiling, a 45 second limit, at most 400 pages and 600,000 characters; a file that is a scan, broken or too slow stays title-only and is marked `textExtracted: false` rather than failing the upload. `POST /api/documents/:id/extract` runs it again (older uploads, or after a failure). arXiv full text is still not kept.
- **Similarity thresholds** re-measured on 54 real OpenAlex papers (9 each from six unrelated fields). Same-field pairs have a median cosine of 0.61 and cross-field pairs 0.02 (max 0.44), so `RELATED_MIN` went from 0.5 to 0.45 (every pair at or above it was same-field; 89% of same-field pairs kept). `FAMILIAR_MIN` 0.6, `NEW_MAX` 0.35 and `RECOMMEND_MIN` 0.35 held up. The set separates broad fields only; neighbouring sub-fields will sit closer, so measure again once real reading libraries exist.
- **Google sign-in** is covered by tests that fake Google's token endpoint, and a live check showed the redirect carries the right client id, redirect URI, state and PKCE challenge, sets `HttpOnly; Secure; SameSite=Lax` state cookies, and rejects a forged or missing state. The step that needs a person is the first real sign-in: it needs OAuth credentials from the Google Cloud console, with `PUBLIC_URL + /api/auth/google/callback` registered as the redirect URI.
