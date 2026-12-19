import { z } from "zod";
import { LibraryEntry } from "./reading.js";
import { CollectionItem, CollectionSummary } from "./collections.js";

// ============================================================================
// Domain model — ported from the legacy Python/Pydantic design (docs/legacy.md)
// ============================================================================

/** Type of the source that produced a document. */
export const SourceType = z.enum(["arxiv", "rss", "reddit", "seed", "manual"]);
export type SourceType = z.infer<typeof SourceType>;

/** A single ingested, searchable document. */
export const Document = z.object({
  id: z.string(),
  title: z.string().min(1),
  url: z.string().url().nullable().optional(),
  source: z.string().min(1),
  sourceType: SourceType,
  summary: z.string().nullable().optional(),
  content: z.string().min(1),
  tags: z.array(z.string()).default([]),
  metadata: z.record(z.unknown()).default({}),
  publishedAt: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type Document = z.infer<typeof Document>;

/** Payload used to create a document (id/createdAt are generated server-side). */
export const DocumentInput = Document.omit({ id: true, createdAt: true });
export type DocumentInput = z.infer<typeof DocumentInput>;
/** A chunk of a document that carries its own embedding. */
export const Chunk = z.object({
  id: z.number(),
  documentId: z.string(),
  chunkIndex: z.number(),
  content: z.string(),
});
export type Chunk = z.infer<typeof Chunk>;

// ============================================================================
// Search API
// ============================================================================

/** Retrieval mode — used by the eval harness to compare techniques. */
export const SearchMode = z.enum([
  "hybrid",
  "bm25",
  "vector",
  "rerank",
  "expand",
  "expand-rerank",
]);
export type SearchMode = z.infer<typeof SearchMode>;

export const SearchRequest = z.object({
  q: z.string().min(1).max(500),
  limit: z.number().int().min(1).max(50).default(10),
  /** Combine BM25 + vector results via reciprocal rank fusion. */
  hybrid: z.boolean().default(true),
  /** Override hybrid: explicit retrieval mode (evaluator uses this). */
  mode: SearchMode.optional(),
  sourceType: SourceType.optional(),
  /** Inclusive ISO date filter on publishedAt. */
  from: z.string().optional(),
  to: z.string().optional(),
  /** Include the best-matching chunk snippet. */
  includeSnippet: z.boolean().default(true),
});
export type SearchRequest = z.infer<typeof SearchRequest>;

/** Per-result retrieval scores (undefined = technique didn't rank this doc). */
export const ScoreBreakdown = z.object({
  rrf: z.number(),
  bm25: z.number().optional(),
  vector: z.number().optional(),
  /** Techniques that surfaced this result. */
  from: z.array(z.enum(["bm25", "vector"])),
});
export type ScoreBreakdown = z.infer<typeof ScoreBreakdown>;

/** The library papers a suggestion is based on. Every suggestion carries these so the UI can say why. */
export const Because = z.object({ documentId: z.string(), title: z.string() });
export type Because = z.infer<typeof Because>;

export const SearchResult = z.object({
  documentId: z.string(),
  chunkId: z.number().optional(),
  title: z.string(),
  url: z.string().nullable().optional(),
  source: z.string(),
  sourceType: SourceType,
  snippet: z.string().optional(),
  score: ScoreBreakdown,
  tags: z.array(z.string()).default([]),
  publishedAt: z.string().nullable().optional(),
  /** Present only when the result is clearly close to (familiar) or far from (new) the user's library. */
  novelty: z.object({ kind: z.enum(["familiar", "new"]), because: z.array(Because).default([]) }).optional(),
  /** LLM reranker justification, when mode=rerank. */
  rerankReason: z.string().optional(),
});
export type SearchResult = z.infer<typeof SearchResult>;

export const SearchResponse = z.object({
  query: z.string(),
  results: z.array(SearchResult),
  meta: z.object({
    tookMs: z.number(),
    candidates: z.number(),
    from: z.object({ bm25: z.number(), vector: z.number() }),
    mode: SearchMode,
    /** true when an LLM reranker actually ran (false = soft fallback to hybrid). */
    reranked: z.boolean(),
    rerankModel: z.string().optional(),
    /** true when query expansion ran (false = soft fallback to single query). */
    expanded: z.boolean(),
    /** Query variants used when expanded. */
    expansions: z.array(z.string()).optional(),
  }),
});
export type SearchResponse = z.infer<typeof SearchResponse>;

// ============================================================================
// Stats / ingest
// ============================================================================

export const Stats = z.object({
  documents: z.number(),
  chunks: z.number(),
  sources: z.record(SourceType, z.number()),
  embeddingModel: z.string(),
  embeddingDim: z.number(),
  lastIngest: z.string().nullable(),
});
export type Stats = z.infer<typeof Stats>;

export const IngestRequest = z.object({
  /** "seed" loads the bundled corpus; "live" fetches configured sources. */
  mode: z.enum(["seed", "live"]).default("seed"),
  sources: z.array(SourceType).optional(),
});
export type IngestRequest = z.infer<typeof IngestRequest>;

export const IngestRun = z.object({
  id: z.string(),
  source: z.string(),
  status: z.enum(["running", "completed", "failed"]),
  itemsFetched: z.number(),
  itemsIndexed: z.number(),
  durationMs: z.number(),
  error: z.string().nullable(),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});
export type IngestRun = z.infer<typeof IngestRun>;

export const AuthUser = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  isAdmin: z.boolean(),
});
export type AuthUser = z.infer<typeof AuthUser>;

/** GET /api/auth/me. `user` is null when signed out. */
export const AuthMe = z.object({
  user: AuthUser.nullable(),
  providers: z.object({ google: z.boolean(), dev: z.boolean() }),
});
export type AuthMe = z.infer<typeof AuthMe>;

// --- Desk (frontend M2). Field names follow docs/spec/backend.md sections 5-6; shape of /workbench is proposed by the frontend, backend to confirm. ---

export const ReadingStatus = z.enum(["unread", "reading", "finished"]);
export type ReadingStatus = z.infer<typeof ReadingStatus>;

export const LibraryItem = z.object({
  documentId: z.string(),
  title: z.string(),
  status: ReadingStatus,
  percent: z.number().nullable(),
  access: z.enum(["open", "paywalled", "unknown"]).default("unknown"),
});
export type LibraryItem = z.infer<typeof LibraryItem>;

export const LibraryList = z.object({ items: z.array(LibraryItem), nextCursor: z.string().nullable().optional() });
export type LibraryList = z.infer<typeof LibraryList>;

export const Workbench = z.object({
  resume: z
    .object({
      documentId: z.string(),
      title: z.string(),
      authors: z.array(z.string()).default([]),
      year: z.number().nullable().optional(),
      percent: z.number().nullable(),
      pageCount: z.number().nullable().optional(),
      pagesRead: z.array(z.number()).default([]),
      lastPage: z.number().nullable().optional(),
      lastHighlight: z.object({ quote: z.string(), page: z.number().nullable().optional() }).nullable().optional(),
    })
    .nullable(),
  alsoOpen: z.array(LibraryItem.pick({ documentId: true, title: true, percent: true })).default([]),
  counts: z.object({ unread: z.number(), reading: z.number(), finished: z.number() }),
  /** Last 7 days, oldest first. */
  minutesPerDay: z.array(z.object({ date: z.string(), minutes: z.number() })).default([]),
  streakDays: z.number().default(0),
  olderNote: z.object({ body: z.string(), documentId: z.string(), title: z.string() }).nullable().optional(),
});
export type Workbench = z.infer<typeof Workbench>;

export const AddUrlResponse = z.object({ jobId: z.string(), documentId: z.string().optional() });
export type AddUrlResponse = z.infer<typeof AddUrlResponse>;

export const JobStatus = z.object({
  id: z.string(),
  status: z.enum(["queued", "running", "done", "failed"]),
  documentId: z.string().optional(),
  error: z.string().optional(),
  /** On done: "link_only" means the page could not be read, so only the link was saved. */
  result: z.object({ title: z.string().optional(), status: z.string().optional(), reason: z.string().optional() }).passthrough().optional(),
});
export type JobStatus = z.infer<typeof JobStatus>;

// --- Reader (frontend M3). Based on backend.md section 5/6; the extra fields on the reader response are proposed by the frontend. ---

export const ReadingPosition = z.union([
  z.object({ page: z.number().int().min(1), offset: z.number().min(0).max(1).default(0) }),
  z.object({ scroll: z.number().min(0).max(1) }),
]);
export type ReadingPosition = z.infer<typeof ReadingPosition>;

/** GET /api/documents/:id/reader */
export const ReaderInfo = z.object({
  document: z.object({
    id: z.string(),
    title: z.string(),
    authors: z.array(z.string()).default([]),
    year: z.number().nullable().optional(),
    url: z.string().nullable().optional(),
  }),
  mode: z.enum(["pdf", "text", "external"]),
  pdfUrl: z.string().optional(),
  fileId: z.string().optional(),
  /** Readable text for mode "text". */
  text: z.string().optional(),
  lastPosition: ReadingPosition.nullable().default(null),
  pagesRead: z.array(z.number()).default([]),
  percent: z.number().nullable().default(null),
  status: ReadingStatus.default("unread"),
});
export type ReaderInfo = z.infer<typeof ReaderInfo>;

/** POST /api/library/:documentId/progress */
export const ProgressBeat = z.object({
  eventId: z.string(),
  position: ReadingPosition,
  pagesRead: z.array(z.number().int().min(1)).default([]),
  pageCount: z.number().int().optional(),
  secondsDelta: z.number().min(0).max(30),
});
export type ProgressBeat = z.infer<typeof ProgressBeat>;

export const ProgressResult = z.object({ percent: z.number().nullable(), status: ReadingStatus });
export type ProgressResult = z.infer<typeof ProgressResult>;

// --- Notes (frontend M4). Shapes follow backend.md section 5. ---

export const AnnotationColor = z.enum(["yellow", "green", "blue", "pink"]);
export type AnnotationColor = z.infer<typeof AnnotationColor>;

export const AnnotationAnchor = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("pdf"),
    page: z.number().int().min(1),
    quote: z.string(),
    prefix: z.string().default(""),
    suffix: z.string().default(""),
    /** Normalised 0..1 to the page. Empty for a note pinned to a page without a selection. */
    rects: z.array(z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })).default([]),
  }),
  z.object({
    type: z.literal("text"),
    quote: z.string(),
    prefix: z.string().default(""),
    suffix: z.string().default(""),
    start: z.number().int().min(0),
    end: z.number().int().min(0),
  }),
]);
export type AnnotationAnchor = z.infer<typeof AnnotationAnchor>;

export const Annotation = z.object({
  id: z.string(),
  documentId: z.string(),
  parentId: z.string().nullable().default(null),
  kind: z.enum(["highlight", "note", "bookmark"]),
  color: AnnotationColor.nullable().default(null),
  bodyMd: z.string().default(""),
  anchor: AnnotationAnchor.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string().optional(),
});
export type Annotation = z.infer<typeof Annotation>;

export const AnnotationList = z.object({ annotations: z.array(Annotation) });
export type AnnotationList = z.infer<typeof AnnotationList>;

export const AnnotationInput = z.object({
  documentId: z.string(),
  kind: Annotation.shape.kind,
  color: AnnotationColor.optional(),
  bodyMd: z.string().max(20_000).optional(),
  anchor: AnnotationAnchor.optional(),
  parentId: z.string().optional(),
});
export type AnnotationInput = z.infer<typeof AnnotationInput>;

// --- Graph (frontend M5). Follows backend.md section 10; node fields beyond id/type/label/status are proposed by the frontend. ---

export const GraphEdgeType = z.enum(["cites", "similar", "author", "tag", "link"]);
export type GraphEdgeType = z.infer<typeof GraphEdgeType>;

export const GraphNode = z.object({
  id: z.string(),
  type: z.enum(["document", "author", "tag"]).default("document"),
  label: z.string(),
  /** Short name for the map (for example "BERT"). Falls back to label. */
  short: z.string().optional(),
  year: z.number().nullable().optional(),
  status: ReadingStatus.optional(),
  percent: z.number().nullable().optional(),
  highlights: z.number().default(0),
  tags: z.array(z.string()).default([]),
});
export type GraphNode = z.infer<typeof GraphNode>;

export const GraphEdge = z.object({
  source: z.string(),
  target: z.string(),
  type: GraphEdgeType,
  weight: z.number().default(1),
});
export type GraphEdge = z.infer<typeof GraphEdge>;

export const GraphResponse = z.object({ nodes: z.array(GraphNode), edges: z.array(GraphEdge) });
export type GraphResponse = z.infer<typeof GraphResponse>;

// --- Suggestions (frontend M6). Embeddings only, no generated text. Endpoints follow backend.md section 13. ---

/** GET /api/documents/:id/related */
export const RelatedList = z.object({
  related: z.array(z.object({ documentId: z.string(), title: z.string(), source: z.string().optional(), year: z.number().nullable().optional(), because: z.array(Because).default([]) })),
});
export type RelatedList = z.infer<typeof RelatedList>;

/** GET /api/recommendations/next. `recommendation` is null when nothing is close enough. */
export const NextRecommendation = z.object({
  recommendation: z.object({ documentId: z.string(), title: z.string(), because: z.array(Because).min(1) }).nullable(),
});
export type NextRecommendation = z.infer<typeof NextRecommendation>;

/** GET /api/documents/:id/tag-suggestions */
export const TagSuggestions = z.object({ suggestions: z.array(z.object({ name: z.string(), votes: z.number() })) });
export type TagSuggestions = z.infer<typeof TagSuggestions>;

/** GET /api/search?scope=notes */
export const NoteSearchResponse = z.object({
  results: z.array(z.object({
    annotationId: z.string(),
    documentId: z.string(),
    title: z.string(),
    page: z.number().nullable().optional(),
    quote: z.string().optional(),
    text: z.string(),
  })),
});
export type NoteSearchResponse = z.infer<typeof NoteSearchResponse>;

// --- Paid sources (frontend). Follows backend.md section 9: track only, never store third-party logins. ---

export const Source = z.object({
  id: z.string(),
  name: z.string().min(1).max(120),
  homepageUrl: z.string().nullable().default(null),
  type: z.enum(["journal", "database", "newsletter", "other"]).default("other"),
  isPaid: z.boolean().default(false),
  accessVia: z.enum(["personal", "institution", "none"]).default("personal"),
  /** Library proxy prefix (https). Used only in the browser to build links. */
  proxyPrefix: z.string().nullable().default(null),
  costAmount: z.number().nullable().default(null),
  costCurrency: z.string().nullable().default(null),
  billingPeriod: z.enum(["monthly", "yearly"]).nullable().default(null),
  /** YYYY-MM-DD */
  renewsOn: z.string().nullable().default(null),
  notes: z.string().max(2000).default(""),
});
export type Source = z.infer<typeof Source>;

export const SourceInput = Source.omit({ id: true });
export type SourceInput = z.infer<typeof SourceInput>;

export const SourceList = z.object({ sources: z.array(Source) });
export type SourceList = z.infer<typeof SourceList>;

/** GET /api/library: the full entries (progress, file, dates), newest read first by default. */
export const LibraryEntries = z.object({ items: z.array(LibraryEntry) });
export type LibraryEntries = z.infer<typeof LibraryEntries>;

/** GET /api/me/usage */
export const Usage = z.object({
  fileBytes: z.number(),
  fileQuotaBytes: z.number(),
  maxFileBytes: z.number(),
  documents: z.number(),
  documentLimit: z.number(),
});
export type Usage = z.infer<typeof Usage>;

/** Tags (yours alone). `count` is how many of your papers carry it, on the list endpoint. */
export const TagItem = z.object({ id: z.string(), name: z.string(), count: z.number().optional() });
export type TagItem = z.infer<typeof TagItem>;
export const TagList = z.object({ tags: z.array(TagItem) });
export type TagList = z.infer<typeof TagList>;

export const PrivacyNotice = z.object({ version: z.string(), text: z.string() });
export type PrivacyNotice = z.infer<typeof PrivacyNotice>;

export const CollectionList = z.object({ collections: z.array(CollectionSummary) });
export type CollectionList = z.infer<typeof CollectionList>;
export const CollectionDetail = CollectionSummary.extend({ items: z.array(CollectionItem) });
export type CollectionDetail = z.infer<typeof CollectionDetail>;
export const CollectionItems = z.object({ items: z.array(CollectionItem) });
export const DocCollections = z.object({ collections: z.array(CollectionSummary.pick({ id: true, name: true })) });
