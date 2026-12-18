import { z } from "zod";

// ============================================================================
// Annotations: highlights, notes, bookmarks and replies. Private to their author.
// ============================================================================

export const AnnotationKind = z.enum(["highlight", "note", "bookmark"]);
export type AnnotationKind = z.infer<typeof AnnotationKind>;

export const AnnotationColor = z.enum(["yellow", "green", "blue", "pink"]);
export type AnnotationColor = z.infer<typeof AnnotationColor>;

const norm = z.number().min(0).max(1);
const Rect = z.object({ x: norm, y: norm, w: norm, h: norm }).strict();

/** A place in a PDF. Rects are fractions of the page, so they survive zooming. Quote plus context re-finds the spot if the file changes. */
export const PdfAnchor = z
  .object({
    type: z.literal("pdf"),
    page: z.number().int().min(1).max(10_000),
    quote: z.string().max(2000).default(""),
    prefix: z.string().max(200).default(""),
    suffix: z.string().max(200).default(""),
    rects: z.array(Rect).max(100).default([]),
  })
  .strict();

/** A place in extracted text, by character offsets. */
export const TextAnchor = z
  .object({
    type: z.literal("text"),
    quote: z.string().max(2000).default(""),
    prefix: z.string().max(200).default(""),
    suffix: z.string().max(200).default(""),
    start: z.number().int().min(0).max(50_000_000),
    end: z.number().int().min(0).max(50_000_000),
  })
  .strict()
  .refine((a) => a.end >= a.start, { message: "end must not be before start" });

export const Anchor = z.union([PdfAnchor, TextAnchor]);
export type Anchor = z.infer<typeof Anchor>;

export const BODY_MAX = 20_000;

export const AnnotationInput = z
  .object({
    documentId: z.string().min(1).max(100),
    kind: AnnotationKind,
    color: AnnotationColor.optional(),
    bodyMd: z.string().max(BODY_MAX).optional(),
    anchor: Anchor.optional(),
    /** A reply to a highlight or note. Replies have no anchor of their own. */
    parentId: z.string().min(1).max(100).optional(),
    fileId: z.string().min(1).max(100).optional(),
  })
  .strict();
export type AnnotationInput = z.infer<typeof AnnotationInput>;

export const AnnotationPatch = z
  .object({ bodyMd: z.string().max(BODY_MAX).optional(), color: AnnotationColor.optional() })
  .strict()
  .refine((p) => p.bodyMd !== undefined || p.color !== undefined, { message: "nothing to change" });

export const AnnotationView = z.object({
  id: z.string(),
  documentId: z.string(),
  fileId: z.string().nullable(),
  parentId: z.string().nullable(),
  kind: AnnotationKind,
  color: AnnotationColor,
  bodyMd: z.string(),
  anchor: Anchor.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AnnotationView = z.infer<typeof AnnotationView>;
