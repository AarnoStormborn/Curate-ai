import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";

/**
 * Full schema for the retrieval database.
 *
 * Two retrieval indexes over the same corpus:
 *  - `documents_fts`  — SQLite FTS5 (BM25) keyword search, rowid = documents.rowid
 *  - `chunks_vec`     — sqlite-vec 0-dim cosine ANN, rowid = document_chunks.id
 *
 * Documents are stored once (with metadata) and chunked; each chunk carries an
 * embedding. Hybrid search fuses the two indexes with reciprocal rank fusion.
 */
export function schemaSql(embeddingDim: number): string {
  return `
CREATE TABLE IF NOT EXISTS documents (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  url          TEXT UNIQUE,
  source       TEXT NOT NULL,
  source_type  TEXT NOT NULL CHECK (source_type IN ('arxiv','rss','reddit','seed','manual')),
  summary      TEXT,
  content      TEXT NOT NULL,
  tags         TEXT NOT NULL DEFAULT '[]',
  metadata     TEXT NOT NULL DEFAULT '{}',
  published_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS document_chunks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index  INTEGER NOT NULL,
  content      TEXT NOT NULL,
  UNIQUE (document_id, chunk_index)
);

CREATE VIRTUAL TABLE IF NOT EXISTS documents_fts USING fts5(
  title, content, tags,
  tokenize = 'porter unicode61'
);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
  embedding float[${embeddingDim}] distance_metric=cosine
);

CREATE TABLE IF NOT EXISTS ingest_runs (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
  items_fetched  INTEGER NOT NULL DEFAULT 0,
  items_indexed  INTEGER NOT NULL DEFAULT 0,
  duration_ms    INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  started_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_chunks_document ON document_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_documents_source_type ON documents(source_type);
CREATE INDEX IF NOT EXISTS idx_documents_published_at ON documents(published_at);
`;
}

/** Accounts: users, the identity that proves who they are, and login sessions. */
export function authSchemaSql(): string {
  return `
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- A user is identified by (provider, subject), never by email alone.
CREATE TABLE IF NOT EXISTS identities (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subject  TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);

-- Only a hash of the session token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_identities_user ON identities(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;
}

/**
 * Ownership. `documents.owner_id` NULL means public (server-imported); otherwise the document is
 * private to that user. The global `url UNIQUE` becomes unique per owner, so one user's URL never
 * collides with, or reveals, another's. Vector rows get a `scope` partition ('public' or a user id)
 * so a query can ask for exactly the scopes the viewer may see.
 *
 * Rebuilds the table (SQLite cannot drop a column constraint), keeping every rowid so the FTS index
 * stays valid. Runs with foreign keys off, as SQLite's table-rebuild procedure requires.
 */
export function ownershipSql(embeddingDim: number): string {
  return `
BEGIN;
CREATE TABLE documents_new (
  id           TEXT PRIMARY KEY,
  owner_id     TEXT REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  url          TEXT,
  source       TEXT NOT NULL,
  source_type  TEXT NOT NULL CHECK (source_type IN ('arxiv','rss','reddit','seed','manual')),
  summary      TEXT,
  content      TEXT NOT NULL,
  tags         TEXT NOT NULL DEFAULT '[]',
  metadata     TEXT NOT NULL DEFAULT '{}',
  published_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO documents_new (rowid, id, title, url, source, source_type, summary, content, tags, metadata, published_at, created_at)
  SELECT rowid, id, title, url, source, source_type, summary, content, tags, metadata, published_at, created_at FROM documents;
DROP TABLE documents;
ALTER TABLE documents_new RENAME TO documents;
CREATE UNIQUE INDEX idx_documents_owner_url ON documents(coalesce(owner_id, ''), url) WHERE url IS NOT NULL;
CREATE INDEX idx_documents_owner ON documents(owner_id);
CREATE INDEX idx_documents_source_type ON documents(source_type);
CREATE INDEX idx_documents_published_at ON documents(published_at);

CREATE TEMP TABLE vec_copy AS SELECT rowid AS chunk_id, embedding FROM chunks_vec;
DROP TABLE chunks_vec;
CREATE VIRTUAL TABLE chunks_vec USING vec0(
  scope text partition key,
  embedding float[${embeddingDim}] distance_metric=cosine
);
INSERT INTO chunks_vec (rowid, scope, embedding) SELECT chunk_id, 'public', embedding FROM vec_copy;
DROP TABLE vec_copy;
COMMIT;
`;
}

/** Personal/paid sources (no credentials, ever) and the background job queue. */
export function sourcesAndJobsSql(): string {
  return `
CREATE TABLE sources (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  homepage_url   TEXT,
  type           TEXT NOT NULL DEFAULT 'other' CHECK (type IN ('journal','database','newsletter','other')),
  is_paid        INTEGER NOT NULL DEFAULT 0,
  access_via     TEXT NOT NULL DEFAULT 'none' CHECK (access_via IN ('personal','institution','none')),
  proxy_prefix   TEXT,
  cost_amount    REAL,
  cost_currency  TEXT,
  billing_period TEXT CHECK (billing_period IN ('monthly','yearly','once')),
  renews_on      TEXT,
  notes          TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_sources_user ON sources(user_id);

ALTER TABLE documents ADD COLUMN source_id TEXT REFERENCES sources(id) ON DELETE SET NULL;

CREATE TABLE jobs (
  id         TEXT PRIMARY KEY,
  user_id    TEXT REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','succeeded','failed')),
  result     TEXT,
  error      TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_jobs_queue ON jobs(status, created_at);
CREATE INDEX idx_jobs_user ON jobs(user_id, status);
`;
}

/** Uploaded files, the personal library with reading progress, and daily reading time. */
export function readingSql(): string {
  return `
CREATE TABLE files (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id   TEXT REFERENCES documents(id) ON DELETE CASCADE,
  sha256        TEXT NOT NULL,
  bytes         INTEGER NOT NULL,
  mime          TEXT NOT NULL,
  original_name TEXT,
  storage_key   TEXT NOT NULL UNIQUE,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_files_user ON files(user_id);
CREATE INDEX idx_files_document ON files(document_id);

CREATE TABLE library_items (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  saved_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  status        TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread','reading','finished')),
  status_manual INTEGER NOT NULL DEFAULT 0,
  percent       INTEGER,
  last_position TEXT,
  pages_read    TEXT NOT NULL DEFAULT '[]',
  page_count    INTEGER,
  seconds_read  INTEGER NOT NULL DEFAULT 0,
  started_at    TEXT,
  finished_at   TEXT,
  last_read_at  TEXT,
  UNIQUE (user_id, document_id)
);
CREATE INDEX idx_library_user_status ON library_items(user_id, status);

CREATE TABLE reading_days (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  seconds_read INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, date)
);

CREATE TABLE progress_events (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, event_id)
);
`;
}

/** Highlights, notes, bookmarks and replies, with a private full-text index kept in step by triggers. */
export function annotationsSql(): string {
  return `
CREATE TABLE annotations (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  file_id     TEXT REFERENCES files(id) ON DELETE SET NULL,
  parent_id   TEXT REFERENCES annotations(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('highlight','note','bookmark')),
  color       TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow','green','blue','pink')),
  body_md     TEXT NOT NULL DEFAULT '',
  anchor_json TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_annotations_doc ON annotations(user_id, document_id);
CREATE INDEX idx_annotations_parent ON annotations(parent_id);

CREATE VIRTUAL TABLE annotations_fts USING fts5(
  body, quote, annotation_id UNINDEXED, user_id UNINDEXED, tokenize = 'porter unicode61'
);
CREATE TRIGGER annotations_ai AFTER INSERT ON annotations BEGIN
  INSERT INTO annotations_fts (body, quote, annotation_id, user_id)
  VALUES (new.body_md, COALESCE(json_extract(new.anchor_json, '$.quote'), ''), new.id, new.user_id);
END;
CREATE TRIGGER annotations_au AFTER UPDATE OF body_md ON annotations BEGIN
  DELETE FROM annotations_fts WHERE annotation_id = old.id;
  INSERT INTO annotations_fts (body, quote, annotation_id, user_id)
  VALUES (new.body_md, COALESCE(json_extract(new.anchor_json, '$.quote'), ''), new.id, new.user_id);
END;
CREATE TRIGGER annotations_ad AFTER DELETE ON annotations BEGIN
  DELETE FROM annotations_fts WHERE annotation_id = old.id;
END;
`;
}

/** Tags, user-made links, and cached document vectors for similarity (related, graph, recommendations). */
export function organizeSql(): string {
  return `
CREATE TABLE tags (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, name)
);
CREATE TABLE taggings (
  tag_id      TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('document')),
  target_id   TEXT NOT NULL,
  PRIMARY KEY (tag_id, target_type, target_id)
);
CREATE INDEX idx_taggings_target ON taggings(target_type, target_id);

CREATE TABLE links (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_type  TEXT NOT NULL CHECK (from_type IN ('document')),
  from_id    TEXT NOT NULL,
  to_type    TEXT NOT NULL CHECK (to_type IN ('document')),
  to_id      TEXT NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, from_type, from_id, to_type, to_id)
);
CREATE INDEX idx_links_user ON links(user_id);

-- Polymorphic rows have no foreign key to documents, so triggers remove them with the document.
CREATE TRIGGER documents_ad_organize AFTER DELETE ON documents BEGIN
  DELETE FROM taggings WHERE target_type = 'document' AND target_id = old.id;
  DELETE FROM links WHERE (from_type = 'document' AND from_id = old.id) OR (to_type = 'document' AND to_id = old.id);
END;

-- The mean of a document's chunk vectors, normalised; built on first use and dropped when its chunks change.
CREATE TABLE document_vectors (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  vector      BLOB NOT NULL
);
CREATE TRIGGER chunks_ad_vector AFTER DELETE ON document_chunks BEGIN
  DELETE FROM document_vectors WHERE document_id = old.document_id;
END;
`;
}

/** Shared cache of public responses from OpenAlex and arXiv. Keys are hashes, so queries are not stored readable. */
export function externalCacheSql(): string {
  return `
CREATE TABLE external_cache (
  key        TEXT PRIMARY KEY,
  body       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_external_cache_expires ON external_cache(expires_at);
`;
}

/** Named, ordered reading lists. Items are documents; deleting a document or a list cleans up its rows. */
export function collectionsSql(): string {
  return `
CREATE TABLE collections (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, name)
);
CREATE TABLE collection_items (
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  added_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (collection_id, document_id)
);
CREATE INDEX idx_collection_items_doc ON collection_items(document_id);
`;
}

const MIGRATIONS: Array<{ version: number; sql: (dim: number) => string; foreignKeysOff?: boolean }> = [
  { version: 1, sql: schemaSql },
  { version: 2, sql: () => authSchemaSql() },
  { version: 3, sql: ownershipSql, foreignKeysOff: true },
  { version: 4, sql: () => sourcesAndJobsSql() },
  { version: 5, sql: () => readingSql() },
  { version: 6, sql: () => annotationsSql() },
  { version: 7, sql: () => organizeSql() },
  { version: 8, sql: () => externalCacheSql() },
  { version: 9, sql: () => collectionsSql() },
];

/** Open (or create) a SQLite database with sqlite-vec + schema applied. */
export function openDb(path: string, embeddingDim = 384): Database.Database {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  sqliteVec.load(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map(
      (r) => r.version,
    ),
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    // PRAGMA foreign_keys is a no-op inside a transaction, so toggle it around the whole migration.
    if (m.foreignKeysOff) db.pragma("foreign_keys = OFF");
    try {
      db.exec(m.sql(embeddingDim));
      db.prepare("INSERT INTO schema_migrations (version) VALUES (?)").run(m.version);
    } catch (err) {
      if (db.inTransaction) db.exec("ROLLBACK");
      throw err;
    } finally {
      if (m.foreignKeysOff) db.pragma("foreign_keys = ON");
    }
  }
  return db;
}
