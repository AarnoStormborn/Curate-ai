import { z } from "zod";

// ============================================================================
// Reader, library and reading progress
// ============================================================================

export const LibraryStatus = z.enum(["unread", "reading", "finished"]);
export type LibraryStatus = z.infer<typeof LibraryStatus>;

/** Where the reader resumes. PDF: page from 1 and offset 0..1 within the page. Text: scroll 0..1. */
export const LastPosition = z.union([
  z.object({ page: z.number().int().min(1).max(10_000), offset: z.number().min(0).max(1).default(0) }).strict(),
  z.object({ scroll: z.number().min(0).max(1) }).strict(),
]);
export type LastPosition = z.infer<typeof LastPosition>;

/** Sent every ~15 seconds while reading, and on close. Retrying one is safe: pages merge and `eventId` dedupes the time. */
export const ProgressEvent = z
  .object({
    eventId: z.string().min(8).max(64).optional(),
    position: LastPosition.optional(),
    pagesRead: z.array(z.number().int().min(1).max(10_000)).max(10_000).optional(),
    pageCount: z.number().int().min(1).max(10_000).optional(),
    /** Active reading time since the last event. */
    secondsDelta: z.number().min(0).max(30).optional(),
  })
  .strict();
export type ProgressEvent = z.infer<typeof ProgressEvent>;

export const LibraryPatch = z.object({ status: LibraryStatus }).strict();

export const LibraryEntry = z.object({
  documentId: z.string(),
  title: z.string(),
  source: z.string(),
  url: z.string().nullable(),
  kind: z.string().nullable(),
  hasFile: z.boolean(),
  savedAt: z.string(),
  status: LibraryStatus,
  statusManual: z.boolean(),
  /** null for link-only items: their status is set by hand. */
  percent: z.number().int().nullable(),
  lastPosition: z.unknown().nullable(),
  pagesRead: z.number().int(),
  pageCount: z.number().int().nullable(),
  secondsRead: z.number().int(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  lastReadAt: z.string().nullable(),
});
export type LibraryEntry = z.infer<typeof LibraryEntry>;
