import { z } from "zod";

/** What a person may change on a document they own. Anything else is rejected, not ignored. */
export const DocumentPatch = z
  .object({
    title: z.string().trim().min(1).max(300).optional(),
    /** One of your own sources, or null to clear it. */
    sourceId: z.string().min(1).max(100).nullable().optional(),
  })
  .strict()
  .refine((p) => p.title !== undefined || p.sourceId !== undefined, { message: "nothing to change" });
export type DocumentPatch = z.infer<typeof DocumentPatch>;
