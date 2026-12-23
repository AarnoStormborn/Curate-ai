import { chunkText } from "./chunker.js";
import { all, get, run, type DB } from "./db.js";
import type { Env } from "./env.js";

export const EMBEDDING_MODEL = "@cf/baai/bge-small-en-v1.5";
export const EMBEDDING_DIM = 384;
const EMBED_BATCH = 100;
const UPSERT_BATCH = 500;

export async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += EMBED_BATCH) {
    // `cls` is the pooling this model was trained for; the default is `mean`.
    const res = (await env.AI.run(EMBEDDING_MODEL, { text: texts.slice(i, i + EMBED_BATCH), pooling: "cls" } as never)) as unknown as { data: number[][] };
    out.push(...res.data);
  }
  return out;
}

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
export function weightedMean(items: Array<{ vector: ArrayLike<number>; weight: number }>): Float32Array | null {
  const first = items[0];
  if (!first) return null;
  const out = new Float32Array(first.vector.length);
  for (const { vector, weight } of items) for (let i = 0; i < out.length; i++) out[i] = out[i]! + vector[i]! * weight;
  return normalise(out);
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

/** Stored vectors for several documents, skipping any not indexed yet. D1 allows 100 parameters, so ids go as JSON. */
export async function documentVectors(db: DB, ids: string[]): Promise<Map<string, Float32Array>> {
  const rows = await all<{ document_id: string; vector: ArrayBuffer | number[] }>(
    db,
    "SELECT document_id, vector FROM document_vectors WHERE document_id IN (SELECT value FROM json_each(?))",
    JSON.stringify(ids),
  );
  return new Map(rows.map((r) => [r.document_id, new Float32Array(new Uint8Array(r.vector).buffer)]));
}

const chunkIds = async (db: DB, documentIds: string[]): Promise<string[]> =>
  (await all<{ id: number }>(db, "SELECT id FROM document_chunks WHERE document_id IN (SELECT value FROM json_each(?))", JSON.stringify(documentIds))).map((r) => String(r.id));

/** Vectorize does not follow D1's cascades: call this before deleting documents. */
export async function removeVectors(env: Env, documentIds: string[]): Promise<void> {
  const ids = await chunkIds(env.DB, documentIds);
  for (let i = 0; i < ids.length; i += EMBED_BATCH) await env.VECTORS.deleteByIds(ids.slice(i, i + EMBED_BATCH));
}

/** (Re)build a document's chunks and vectors. Safe to run again. */
export async function indexDocument(env: Env, documentId: string): Promise<void> {
  const db = env.DB;
  const doc = await get<{ owner_id: string | null; content: string }>(db, "SELECT owner_id, content FROM documents WHERE id = ?", documentId);
  if (!doc) return;
  await removeVectors(env, [documentId]);
  await run(db, "DELETE FROM document_chunks WHERE document_id = ?", documentId);
  const chunks = chunkText(doc.content);
  if (!chunks.length) return;
  await run(db, "INSERT INTO document_chunks (document_id, chunk_index, content) SELECT ?, key, value FROM json_each(?)", documentId, JSON.stringify(chunks));
  const rows = await all<{ id: number; content: string }>(db, "SELECT id, content FROM document_chunks WHERE document_id = ? ORDER BY chunk_index", documentId);
  const embeddings = await embed(env, rows.map((r) => r.content));
  const namespace = doc.owner_id ?? "public";
  for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
    await env.VECTORS.upsert(
      rows.slice(i, i + UPSERT_BATCH).map((r, j) => ({ id: String(r.id), values: embeddings[i + j]!, namespace, metadata: { documentId } })),
    );
  }
  const mean = weightedMean(embeddings.map((vector) => ({ vector, weight: 1 })))!;
  // Nothing is stored for a document deleted while we worked.
  const kept = await db
    .prepare("INSERT OR REPLACE INTO document_vectors (document_id, vector) SELECT id, ? FROM documents WHERE id = ?")
    .bind(mean.buffer as ArrayBuffer, documentId)
    .run();
  if (!kept.meta.changes) await env.VECTORS.deleteByIds(rows.map((r) => String(r.id)));
}

/** Index in the background: on the queue, or in-process under `next dev`. A failure leaves keyword search working. */
export async function requestIndex(env: Env, documentId: string): Promise<void> {
  const failed = (e: unknown) => console.error(`indexing ${documentId} was not completed`, e);
  if (env.JOBS_INLINE === "true") void indexDocument(env, documentId).catch(failed);
  else await env.JOBS.send({ index: documentId }).catch(failed);
}

export interface VectorHit {
  chunkId: number;
  documentId: string;
  score: number;
}

/** Nearest chunks among public documents and the viewer's own: one query per namespace they may see. */
export async function vectorSearch(env: Env, vector: number[], viewer: string | null): Promise<VectorHit[]> {
  const scopes = viewer ? ["public", viewer] : ["public"];
  const found = await Promise.all(scopes.map((namespace) => env.VECTORS.query(vector, { topK: 50, namespace, returnMetadata: "all" })));
  return found
    .flatMap((f) => f.matches)
    .map((m) => ({ chunkId: Number(m.id), documentId: String(m.metadata?.documentId), score: m.score }))
    .sort((a, b) => b.score - a.score);
}
