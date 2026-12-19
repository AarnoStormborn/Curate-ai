import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import type Database from "better-sqlite3";
import type { Config } from "./config.js";
import type { Embedder } from "./embeddings/types.js";
import type { SearchService } from "./retrieval/search.js";
import type { IngestService } from "./services/ingest.js";
import { healthRoutes } from "./routes/health.js";
import { statsRoutes } from "./routes/stats.js";
import { searchRoutes } from "./routes/search.js";
import { documentRoutes } from "./routes/documents.js";
import { ingestRoutes } from "./routes/ingest.js";
import { registerAuth } from "./auth/plugin.js";
import { authRoutes } from "./auth/routes.js";
import { createGoogleClient, type GoogleClient } from "./auth/google.js";
import { jobRoutes } from "./routes/jobs.js";
import { fileRoutes } from "./routes/files.js";
import { readingRoutes } from "./routes/reading.js";
import { annotationRoutes } from "./routes/annotations.js";
import { organizeRoutes } from "./routes/organize.js";
import { insightRoutes } from "./routes/insights.js";
import { discoverRoutes } from "./routes/discover.js";
import { collectionRoutes } from "./routes/collections.js";
import { privacyRoutes } from "./routes/privacy.js";
import { extractPdfText, type PdfExtractor } from "./pdf/extract.js";
import { extractDocumentText } from "./services/extract.js";
import { importDiscovery, type DiscoveryDeps } from "./services/discovery.js";
import { createLocalFileStore, type FileStore } from "./storage/file-store.js";
import { sourceRoutes } from "./routes/sources.js";
import { createSafeFetch, type SafeFetch } from "./net/safe-fetch.js";
import { createJobRunner, type JobRunner } from "./services/jobs.js";
import { createGate, importUrl } from "./services/url-import.js";

export interface AppDeps {
  db: Database.Database;
  embedder: Embedder;
  search: SearchService;
  ingest: IngestService;
  config: Config;
  logger?: boolean;
  /** Override the Google client (tests). */
  google?: GoogleClient;
  /** Override the SSRF-safe fetcher (tests). */
  safeFetch?: SafeFetch;
  /** Override where uploaded files are stored (tests). */
  files?: FileStore;
  /** Override the job runner (tests). */
  jobs?: JobRunner;
  /** Reads text out of a PDF. Defaults to a sandboxed worker thread; tests pass a stub. */
  pdfExtractor?: PdfExtractor;
  /** Spacing between arXiv API calls. Default 3s, as its terms ask. */
  arxivIntervalMs?: number;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: deps.logger ?? { level: deps.config.LOG_LEVEL },
    trustProxy: deps.config.TRUST_PROXY === "true",
  });

  // Limits apply only where a route opts in with `config.rateLimit` (auth, search, document writes).
  void app.register(rateLimit, { global: false });

  void app.register(cors, {
    origin: deps.config.FRONTEND_ORIGIN.split(",").map((s) => s.trim()),
  });

  registerAuth(app, { db: deps.db, config: deps.config });
  const google =
    deps.google ??
    createGoogleClient({
      clientId: deps.config.GOOGLE_CLIENT_ID,
      clientSecret: deps.config.GOOGLE_CLIENT_SECRET,
      redirectUri: deps.config.PUBLIC_URL.replace(/\/+$/, "") + "/api/auth/google/callback",
    });
  // The passwordless dev sign-in is only ever available on a loopback-bound server.
  const loopback = ["127.0.0.1", "::1", "localhost"].includes(deps.config.HOST);
  const devLogin = deps.config.AUTH_DEV === "true" && loopback;
  void app.register(authRoutes, { db: deps.db, config: deps.config, google, devLogin, files: deps.files ?? createLocalFileStore(deps.config.FILES_DIR) });

  void app.register(healthRoutes, { db: deps.db });
  void app.register(statsRoutes, { db: deps.db, embedder: deps.embedder });
  void app.register(searchRoutes, { search: deps.search, db: deps.db });
  const safeFetch = deps.safeFetch ?? createSafeFetch();
  const arxivGate = createGate(deps.arxivIntervalMs ?? 3000);
  const discoveryDeps: DiscoveryDeps = {
    db: deps.db, embedder: deps.embedder, safeFetch, arxivGate, mailto: deps.config.OPENALEX_MAILTO, maxDocsPerUser: deps.config.MAX_DOCS_PER_USER,
  };
  const files = deps.files ?? createLocalFileStore(deps.config.FILES_DIR);
  const pdfExtractor = deps.pdfExtractor ?? extractPdfText;
  const jobs =
    deps.jobs ??
    createJobRunner(
      deps.db,
      {
        "import-url": (payload, ctx) =>
          importUrl(
            { db: deps.db, embedder: deps.embedder, safeFetch, maxDocsPerUser: deps.config.MAX_DOCS_PER_USER, arxivGate },
            ctx.userId!,
            payload as { url: string; title?: string },
          ),
        "extract-text": (payload, ctx) =>
          extractDocumentText({ db: deps.db, embedder: deps.embedder, files, extractor: pdfExtractor }, ctx.userId!, (payload as { documentId: string }).documentId),
        "import-discovery": (payload, ctx) =>
          importDiscovery(discoveryDeps, ctx.userId!, payload as { provider: "openalex" | "arxiv"; externalId: string }),
      },
      { log: (m, e) => app.log.error({ err: e }, m) },
    );
  app.addHook("onClose", async () => jobs.close());

  void app.register(documentRoutes, { db: deps.db, embedder: deps.embedder, config: deps.config, jobs, files });
  void app.register(fileRoutes, { db: deps.db, embedder: deps.embedder, config: deps.config, files, jobs });
  void app.register(readingRoutes, { db: deps.db });
  void app.register(annotationRoutes, { db: deps.db });
  void app.register(organizeRoutes, { db: deps.db });
  void app.register(insightRoutes, { db: deps.db });
  void app.register(collectionRoutes, { db: deps.db });
  void app.register(privacyRoutes, { contact: deps.config.CONTACT_EMAIL });
  void app.register(discoverRoutes, { deps: discoveryDeps, jobs });
  void app.register(jobRoutes, { jobs });
  void app.register(sourceRoutes, { db: deps.db });
  void app.register(ingestRoutes, { ingest: deps.ingest });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodValidationError) {
      void reply.code(400).send({ error: "validation_error", details: err.details });
      return;
    }
    // Client errors raised by Fastify or plugins (bad JSON, rate limit, ...) keep their status.
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      void reply.code(status).send({ error: status === 429 ? "rate_limited" : "bad_request", message: (err as Error).message });
      return;
    }
    app.log.error(err, "unhandled error");
    void reply.code(500).send({ error: "internal_error" });
  });

  return app;
}

/** Internal wrapper so route handlers can return 400s for schema failures. */
export class ZodValidationError extends Error {
  constructor(public details: unknown) {
    super("validation_error");
  }
}
