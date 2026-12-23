-- Schema of the SQLite app (all migrations applied), without sqlite-vec tables: vectors live in Vectorize.

-- table document_chunks
CREATE TABLE document_chunks (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id  TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  chunk_index  INTEGER NOT NULL,
  content      TEXT NOT NULL,
  UNIQUE (document_id, chunk_index)
);

-- table documents_fts
CREATE VIRTUAL TABLE documents_fts USING fts5(
  title, content, tags,
  tokenize = 'porter unicode61'
);

-- table ingest_runs
CREATE TABLE ingest_runs (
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

-- table users
CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL,
  name       TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- table identities
CREATE TABLE identities (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subject  TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);

-- table sessions
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL
);

-- table documents
CREATE TABLE "documents" (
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
, source_id TEXT REFERENCES sources(id) ON DELETE SET NULL);

-- table sources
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

-- table jobs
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

-- table files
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

-- table library_items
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

-- table reading_days
CREATE TABLE reading_days (
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date         TEXT NOT NULL,
  seconds_read INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, date)
);

-- table progress_events
CREATE TABLE progress_events (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id   TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, event_id)
);

-- table annotations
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

-- table annotations_fts
CREATE VIRTUAL TABLE annotations_fts USING fts5(
  body, quote, annotation_id UNINDEXED, user_id UNINDEXED, tokenize = 'porter unicode61'
);

-- table tags
CREATE TABLE tags (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, name)
);

-- table taggings
CREATE TABLE taggings (
  tag_id      TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('document')),
  target_id   TEXT NOT NULL,
  PRIMARY KEY (tag_id, target_type, target_id)
);

-- table links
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

-- table external_cache
CREATE TABLE external_cache (
  key        TEXT PRIMARY KEY,
  body       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- table collections
CREATE TABLE collections (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL COLLATE NOCASE,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, name)
);

-- table collection_items
CREATE TABLE collection_items (
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  added_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (collection_id, document_id)
);

-- index idx_chunks_document
CREATE INDEX idx_chunks_document ON document_chunks(document_id);

-- index idx_identities_user
CREATE INDEX idx_identities_user ON identities(user_id);

-- index idx_sessions_user
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- index idx_documents_owner_url
CREATE UNIQUE INDEX idx_documents_owner_url ON documents(coalesce(owner_id, ''), url) WHERE url IS NOT NULL;

-- index idx_documents_owner
CREATE INDEX idx_documents_owner ON documents(owner_id);

-- index idx_documents_source_type
CREATE INDEX idx_documents_source_type ON documents(source_type);

-- index idx_documents_published_at
CREATE INDEX idx_documents_published_at ON documents(published_at);

-- index idx_sources_user
CREATE INDEX idx_sources_user ON sources(user_id);

-- index idx_jobs_queue
CREATE INDEX idx_jobs_queue ON jobs(status, created_at);

-- index idx_jobs_user
CREATE INDEX idx_jobs_user ON jobs(user_id, status);

-- index idx_files_user
CREATE INDEX idx_files_user ON files(user_id);

-- index idx_files_document
CREATE INDEX idx_files_document ON files(document_id);

-- index idx_library_user_status
CREATE INDEX idx_library_user_status ON library_items(user_id, status);

-- index idx_annotations_doc
CREATE INDEX idx_annotations_doc ON annotations(user_id, document_id);

-- index idx_annotations_parent
CREATE INDEX idx_annotations_parent ON annotations(parent_id);

-- index idx_taggings_target
CREATE INDEX idx_taggings_target ON taggings(target_type, target_id);

-- index idx_links_user
CREATE INDEX idx_links_user ON links(user_id);

-- index idx_external_cache_expires
CREATE INDEX idx_external_cache_expires ON external_cache(expires_at);

-- index idx_collection_items_doc
CREATE INDEX idx_collection_items_doc ON collection_items(document_id);

-- trigger annotations_ai
CREATE TRIGGER annotations_ai AFTER INSERT ON annotations BEGIN
  INSERT INTO annotations_fts (body, quote, annotation_id, user_id)
  VALUES (new.body_md, COALESCE(json_extract(new.anchor_json, '$.quote'), ''), new.id, new.user_id);
END;

-- trigger annotations_au
CREATE TRIGGER annotations_au AFTER UPDATE OF body_md ON annotations BEGIN
  DELETE FROM annotations_fts WHERE annotation_id = old.id;
  INSERT INTO annotations_fts (body, quote, annotation_id, user_id)
  VALUES (new.body_md, COALESCE(json_extract(new.anchor_json, '$.quote'), ''), new.id, new.user_id);
END;

-- trigger annotations_ad
CREATE TRIGGER annotations_ad AFTER DELETE ON annotations BEGIN
  DELETE FROM annotations_fts WHERE annotation_id = old.id;
END;

-- trigger documents_ad_organize
CREATE TRIGGER documents_ad_organize AFTER DELETE ON documents BEGIN
  DELETE FROM taggings WHERE target_type = 'document' AND target_id = old.id;
  DELETE FROM links WHERE (from_type = 'document' AND from_id = old.id) OR (to_type = 'document' AND to_id = old.id);
END;

