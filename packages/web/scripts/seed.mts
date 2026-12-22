/** Writes the built-in seed corpus as SQL for a local D1: `pnpm seed:local`. */
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { SEED_DOCUMENTS } from "../../backend/src/seed/corpus.ts";

const q = (v: unknown): string => (v == null ? "NULL" : `'${String(v).replaceAll("'", "''")}'`);
const sql = SEED_DOCUMENTS.map((d: any) => {
  const id = createHash("sha256").update(d.url ?? d.title).digest("hex").slice(0, 32);
  return `INSERT OR IGNORE INTO documents (id, title, url, source, source_type, summary, content, tags, metadata, published_at)
VALUES (${[id, d.title, d.url, d.source, d.sourceType ?? "seed", d.summary, d.content, JSON.stringify(d.tags ?? []), JSON.stringify(d.metadata ?? {}), d.publishedAt].map(q).join(", ")});
INSERT INTO documents_fts (rowid, title, content, tags) SELECT rowid, title, content, tags FROM documents WHERE id = ${q(id)} AND rowid NOT IN (SELECT rowid FROM documents_fts);`;
}).join("\n");
writeFileSync(new URL("../.wrangler/seed.sql", import.meta.url), sql);
