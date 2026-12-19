import type Database from "better-sqlite3";

const toFloats = (buf: Buffer): Float32Array => new Float32Array(new Uint8Array(buf).buffer);

function normalise(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

/** Cosine of two normalised vectors. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

/** Weighted sum of vectors, normalised. Null when there is nothing to add up. */
export function weightedMean(items: Array<{ vector: Float32Array; weight: number }>): Float32Array | null {
  const first = items[0];
  if (!first) return null;
  const out = new Float32Array(first.vector.length);
  for (const { vector, weight } of items) for (let i = 0; i < out.length; i++) out[i] = out[i]! + vector[i]! * weight;
  return normalise(out);
}

/**
 * One vector per document: the mean of its chunk vectors, normalised. Built from the stored chunk
 * embeddings on first use (no model call) and cached; the cache entry is dropped when chunks change.
 */
export function documentVector(db: Database.Database, documentId: string): Float32Array | null {
  const cached = db.prepare("SELECT vector FROM document_vectors WHERE document_id = ?").get(documentId) as { vector: Buffer } | undefined;
  if (cached) return toFloats(cached.vector);
  const ids = db.prepare("SELECT id FROM document_chunks WHERE document_id = ?").all(documentId) as Array<{ id: number }>;
  if (ids.length === 0) return null;
  const get = db.prepare("SELECT embedding FROM chunks_vec WHERE rowid = ?");
  let sum: Float32Array | null = null;
  for (const { id } of ids) {
    const row = get.get(BigInt(id)) as { embedding: Buffer } | undefined;
    if (!row) continue;
    const v = toFloats(row.embedding);
    if (!sum) sum = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) sum[i] = sum[i]! + v[i]!;
  }
  if (!sum) return null;
  normalise(sum);
  db.prepare("INSERT OR REPLACE INTO document_vectors (document_id, vector) VALUES (?, ?)").run(documentId, Buffer.from(sum.buffer));
  return sum;
}

/** Vectors for several documents, skipping any that have none. */
export function documentVectors(db: Database.Database, ids: string[]): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>();
  for (const id of ids) {
    const v = documentVector(db, id);
    if (v) out.set(id, v);
  }
  return out;
}

/** The most similar entries to `target`, best first. */
export function nearest(target: Float32Array, pool: Map<string, Float32Array>, k: number, min: number, exclude?: string): Array<{ id: string; score: number }> {
  const scored: Array<{ id: string; score: number }> = [];
  for (const [id, v] of pool) {
    if (id === exclude) continue;
    const score = cosine(target, v);
    if (score >= min) scored.push({ id, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, k);
}
