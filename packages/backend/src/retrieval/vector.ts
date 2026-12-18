import type Database from "better-sqlite3";

export interface VectorHit {
  chunkId: number;
  documentId: string;
  /** Cosine distance (0 = identical). */
  distance: number;
}

/**
 * ANN vector search over chunk embeddings (sqlite-vec cosine).
 * The index is partitioned by scope, so the query names exactly the scopes the viewer may see
 * ('public' plus their own) and top-k is taken inside each scope, never across other users' rows.
 * Returns top-k chunks; callers roll chunks up to documents.
 */
export function vectorSearch(
  db: Database.Database,
  embedding: Float32Array,
  limit: number,
  viewerId: string | null = null,
): VectorHit[] {
  const stmt = db.prepare(
    `SELECT v.rowid AS chunk_id, c.document_id AS document_id, v.distance
     FROM chunks_vec v
     JOIN document_chunks c ON c.id = v.rowid
     WHERE v.embedding MATCH ?
       AND k = ?
       AND v.scope = ?
     ORDER BY v.distance ASC`,
  );
  const scopes = viewerId ? ["public", viewerId] : ["public"];
  const hits = scopes.flatMap(
    (scope) => stmt.all(embedding, limit, scope) as Array<{ chunk_id: number; document_id: string; distance: number }>,
  );
  return hits
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map((r) => ({ chunkId: r.chunk_id, documentId: r.document_id, distance: r.distance }));
}
