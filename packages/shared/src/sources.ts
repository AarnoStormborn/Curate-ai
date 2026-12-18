import { z } from "zod";

// ============================================================================
// Personal and paid sources, URL import and background jobs
// ============================================================================

/** http(s) link with a host and no `user:pass@` part. Written as a pattern because this package runs in browsers and Node. */
const plainUrl = (protocols: string[], max = 500) => {
  const pattern = new RegExp(`^(?:${protocols.map((p) => p.replace(":", "")).join("|")}):\\/\\/[^\\s/?#@]+(?:[/?#]\\S*)?$`, "i");
  return z
    .string()
    .trim()
    .max(max)
    .refine((value) => pattern.test(value), protocols.length === 1 ? "must be a plain https link" : "must be a plain http(s) link");
};

/**
 * Notes are free text, so refuse anything that looks like a stored secret ("password: ...",
 * "api key = ..."). The app never stores credentials for other sites; the UI repeats this warning.
 */
const CREDENTIAL_PATTERN = /\b(password|passwd|pwd|secret|api[ _-]?key|token|cookie|otp|2fa)\b\s*[:=]/i;

export const SourceKind = z.enum(["journal", "database", "newsletter", "other"]);
export const AccessVia = z.enum(["personal", "institution", "none"]);
export const BillingPeriod = z.enum(["monthly", "yearly"]);

/** Unknown fields are rejected on purpose, so a client cannot send a `password` field and have it ignored silently. */
export const SourceWrite = z
  .object({
    name: z.string().trim().min(1).max(100),
    homepageUrl: plainUrl(["http:", "https:"]).nullable().optional(),
    type: SourceKind.default("other"),
    isPaid: z.boolean().default(false),
    accessVia: AccessVia.default("none"),
    /** An institution's library proxy prefix. Used only in the browser; the server never fetches through it. */
    proxyPrefix: plainUrl(["https:"]).nullable().optional(),
    costAmount: z.number().min(0).max(1_000_000).nullable().optional(),
    costCurrency: z.string().regex(/^[A-Z]{3}$/, "use a 3-letter code such as USD").nullable().optional(),
    billingPeriod: BillingPeriod.nullable().optional(),
    renewsOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")
      .refine((d) => !Number.isNaN(Date.parse(d)), "not a real date")
      .nullable()
      .optional(),
    notes: z
      .string()
      .max(1000)
      .refine((n) => !CREDENTIAL_PATTERN.test(n), "do not store passwords, keys or tokens here")
      .nullable()
      .optional(),
  })
  .strict();
export type SourceWrite = z.infer<typeof SourceWrite>;

export const SourcePatch = SourceWrite.partial();
export type SourcePatch = z.infer<typeof SourcePatch>;

export const SourceRecord = z.object({
  id: z.string(),
  name: z.string(),
  homepageUrl: z.string().nullable(),
  type: SourceKind,
  isPaid: z.boolean(),
  accessVia: AccessVia,
  proxyPrefix: z.string().nullable(),
  costAmount: z.number().nullable(),
  costCurrency: z.string().nullable(),
  billingPeriod: BillingPeriod.nullable(),
  renewsOn: z.string().nullable(),
  /** Always a string (empty when none), as the app expects. */
  notes: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SourceRecord = z.infer<typeof SourceRecord>;

export const UrlImportRequest = z
  .object({
    url: z.string().trim().min(1).max(2048),
    /** Used as the title when the page cannot be read. */
    title: z.string().trim().min(1).max(300).optional(),
  })
  .strict();
export type UrlImportRequest = z.infer<typeof UrlImportRequest>;

export const JobState = z.enum(["queued", "running", "succeeded", "failed"]);
export type JobState = z.infer<typeof JobState>;

/** What the URL import job reports when it finishes. */
export const UrlImportResult = z.object({
  documentId: z.string(),
  title: z.string(),
  /** `indexed`: page text is searchable. `link_only`: saved as a link. `duplicate`: already in your documents. */
  status: z.enum(["indexed", "link_only", "duplicate"]),
  /** Why a link was saved without text. */
  reason: z.enum(["pdf", "no_text", "blocked", "arxiv_lookup_failed"]).optional(),
});
export type UrlImportResult = z.infer<typeof UrlImportResult>;

export const Job = z.object({
  id: z.string(),
  type: z.string(),
  status: JobState,
  result: z.unknown().nullable(),
  /** A message safe to show the user. */
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Job = z.infer<typeof Job>;
