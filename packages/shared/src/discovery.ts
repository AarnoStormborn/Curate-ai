import { z } from "zod";

// ============================================================================
// Discovery: live search of OpenAlex and arXiv, and importing a result.
// ============================================================================

export const DiscoveryProvider = z.enum(["openalex", "arxiv"]);
export type DiscoveryProvider = z.infer<typeof DiscoveryProvider>;

export const DiscoveryResult = z.object({
  provider: DiscoveryProvider,
  /** OpenAlex: `W123`. arXiv: `1706.03762`. */
  externalId: z.string(),
  title: z.string(),
  authors: z.array(z.string()),
  year: z.number().nullable(),
  abstract: z.string(),
  /** A page for people to open. */
  url: z.string(),
  /** A PDF the browser may open directly, when the provider says one is freely available. */
  pdfUrl: z.string().nullable(),
  openAccess: z.boolean(),
  citedBy: z.number().nullable(),
  venue: z.string().nullable(),
  /** The id of your copy, when you have already imported it. */
  savedDocumentId: z.string().nullable(),
});
export type DiscoveryResult = z.infer<typeof DiscoveryResult>;

export const DiscoverResponse = z.object({
  results: z.array(DiscoveryResult),
  /** A provider that failed or timed out; the others are still shown. */
  errors: z.array(z.object({ provider: DiscoveryProvider, message: z.string() })),
});
export type DiscoverResponse = z.infer<typeof DiscoverResponse>;

export const DiscoverImportRequest = z
  .object({
    provider: DiscoveryProvider,
    externalId: z.string().min(1).max(64),
  })
  .strict()
  .superRefine((v, ctx) => {
    const ok = v.provider === "openalex" ? /^W\d{1,12}$/.test(v.externalId) : /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})$/.test(v.externalId);
    if (!ok) ctx.addIssue({ code: "custom", path: ["externalId"], message: "not a valid id for that provider" });
  });
export type DiscoverImportRequest = z.infer<typeof DiscoverImportRequest>;
