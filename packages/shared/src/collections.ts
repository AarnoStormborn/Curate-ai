import { z } from "zod";

// ============================================================================
// Collections: named, ordered reading lists. Private to their owner.
// ============================================================================

const name = z.string().trim().min(1).max(80);
const description = z.string().trim().max(500);

export const CollectionWrite = z.object({ name, description: description.optional() }).strict();
export type CollectionWrite = z.infer<typeof CollectionWrite>;

export const CollectionPatch = z
  .object({ name: name.optional(), description: description.optional() })
  .strict()
  .refine((p) => p.name !== undefined || p.description !== undefined, { message: "nothing to change" });

export const CollectionItemWrite = z.object({ documentId: z.string().min(1).max(100) }).strict();

export const CollectionOrder = z.object({ documentIds: z.array(z.string().min(1).max(100)).max(500) }).strict();

export const CollectionSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  count: z.number().int(),
  /** Items you have finished, for a progress bar. */
  finished: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type CollectionSummary = z.infer<typeof CollectionSummary>;

export const CollectionItem = z.object({
  documentId: z.string(),
  title: z.string(),
  position: z.number().int(),
  addedAt: z.string(),
  /** Null when the paper is not in your library. */
  status: z.enum(["unread", "reading", "finished"]).nullable(),
  percent: z.number().int().nullable(),
});
export type CollectionItem = z.infer<typeof CollectionItem>;
