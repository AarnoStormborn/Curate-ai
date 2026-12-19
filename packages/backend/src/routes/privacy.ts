import type { FastifyInstance } from "fastify";
import { PRIVACY_VERSION, privacyNotice } from "../legal/privacy.js";

export function privacyRoutes(app: FastifyInstance, opts: { contact: string }): void {
  app.get("/api/privacy", async (_req, reply) => {
    void reply.header("cache-control", "public, max-age=3600");
    return { version: PRIVACY_VERSION, text: privacyNotice(opts.contact) };
  });
}
