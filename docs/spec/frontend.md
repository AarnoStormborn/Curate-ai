# Curate AI frontend spec (phase 1)

Mockup: [`../mockups/index.html`](../mockups/index.html). Sample data only; nothing is wired to the backend.

## Principles
One primary action per screen. Borders over shadows. Serif for titles and paper text, system sans for UI.

## Design tokens
| Token | Light | Dark |
|---|---|---|
| `--bg` | #fbfaf8 | #111214 |
| `--surface` | #ffffff | #17181b |
| `--border` | #e7e4de | #282a2f |
| `--text` | #1d1c1a | #e6e4df |
| `--muted` | #77736b | #908d86 |
| `--accent` | #3d5a80 | #93b0d8 |
| `--on-accent` | #ffffff | #111214 |
| `--mark` | #fbeaa5 | #5a4d1c |

Radius 8px. Body 15px, reader 18px/1.75. Single column below 720px.
Theme: follow `prefers-color-scheme` until the user toggles, then store the choice.

## Routes
| Route | Mockup hash | View | Auth |
|---|---|---|---|
| `/` | `#/` | Landing | no |
| `/login` | `#/login` | Google sign-in | no |
| `/home` | `#/home` | Workbench | yes |
| `/search?q=&source=` | `#/search` | Results | yes |
| `/read/:docId` | `#/read` | Reader | yes |
| `/graph` | `#/graph` | Reading graph | yes |

## Components
`AppNav`, `ThemeToggle`, `AuthPanel`, `AddLinkForm`, `ResumeCard`, `PageStrip`, `Shelf`, `WeekRhythm`, `MarginNote`, `PaperCard`,
`SearchBar`, `SourceChips`, `ResultItem` (replaces `ResultCard`; hide scores and retrieval modes),
`ReaderBody`, `HighlightLayer`, `SelectionToolbar`, `PdfViewer` (page strip, zoom, dim, link to source; the only reader for papers; text view is for web articles only), `NotesPanel` (comment threads, colour filter, jump to highlight, Markdown copy), `GraphCanvas` (map, timeline and focus layouts), `GraphFilters`, `GraphPanel` (connections, path, manual link, read-next).
Every data view also needs loading, empty and error states (not all drawn in the mockup).

## Data needed from the backend
All user data is per account. Today's API covers search, stats and ingest only, as used by `App.tsx`.

Endpoints and field names follow [`backend.md`](backend.md) sections 5 and 6, all under `/api`.
Status values are `unread` / `reading` / `finished`, shown as "To read" / "Reading" / "Read".

| View | Needs | Endpoint |
|---|---|---|
| Login | session, user profile | `GET /auth/google`, `GET /me`, `POST /auth/logout` |
| Workbench | continue reading, recent notes, counts, renewals, items by status | `GET /workbench`, `GET /library` |
| Desk extras | pages read per paper, last highlight, minutes per day, one older note, most frequent tag | `GET /workbench` (needs per-day reading totals) |
| Add link | create from URL; job status | `POST /documents/url`, `GET /jobs/:id` |
| Search | title, source, date, snippet, url, saved state, access | `GET /search`, `GET /discover`, `POST /discover/import` |
| Save | add to library, change status | `PUT /library/:documentId`, `PATCH /library/:documentId` |
| Reader | metadata, reader mode, file, progress | `GET /documents/:id`, `GET /documents/:id/reader`, `POST /library/:documentId/progress` |
| Notes | highlights, notes, bookmarks with anchors | `GET /documents/:id/annotations`, `POST /annotations`, `PATCH/DELETE /annotations/:id` |
| Graph | nodes (title, short label, year, status, highlight count, tags), typed edges; path and read-next are computed in the browser | `GET /graph`, `POST /links` |
| Paid sources | name, access route, renewal date | CRUD `/sources` (no view drawn yet) |

## AI features (embeddings only, no chat)
| Where | Feature | Shown as |
|---|---|---|
| Search | Search by meaning, "My notes" scope | normal results; notes results show the note and its page |
| Search | New to you | tag "Familiar" or "New territory" with the reason on hover |
| Reader | Related papers | collapsible list under the notes, with "Because…" and a save button |
| Workbench | Read next | one card with the paper and "Because you highlighted …" |
| Add link | Suggested tags | chips after adding; click to accept, ignore to dismiss |
Rules: always show why a suggestion appears; hide the feature instead of showing a weak match; never call it a chat or assistant. Endpoints are in backend.md section 13.

## Open decisions
1. Reader format: the mockup shows extracted text, but backend.md section 8 loads arXiv PDFs from arxiv.org and does not host them. Recommended: pdf.js for PDFs, text view for web pages.
2. Progress: furthest scroll or page reached, versus manual. "Mark as read" stays manual either way.
3. Graph edges: the mockup follows backend.md section 10 (citations, similarity, authors, tags, user links). Topics are user tags.
4. Email fallback: the mockup draws one; the backend spec recommends Google only at launch.
5. Paid sources: track only, or also fetch with the user's access? Track only is the safer start (licensing).
6. Router and graph library. Suggested: React Router; plain SVG until graphs exceed roughly 200 nodes.
7. Fate of re-seed / fetch-live buttons and retrieval mode picker: move behind a developer setting?
