-- One vector per document (mean of its chunk vectors) for related papers, recommendations and the graph.
-- Chunk vectors themselves live in Vectorize.
CREATE TABLE document_vectors (
  document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  vector      BLOB NOT NULL
);
