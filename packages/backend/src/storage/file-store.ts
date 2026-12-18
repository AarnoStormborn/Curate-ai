import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export class FileStoreError extends Error {
  constructor(
    public readonly code: "too_large" | "bad_type" | "not_found",
    message: string,
  ) {
    super(message);
    this.name = "FileStoreError";
  }
}

export interface PutOptions {
  /** Abort and discard when the file grows past this many bytes. */
  maxBytes: number;
  /** Inspect the first bytes; return false to refuse the file. */
  acceptHead?: (head: Buffer) => boolean;
}

export interface StoredFile {
  bytes: number;
  sha256: string;
}

export interface OpenedFile {
  stream: Readable;
  size: number;
}

/**
 * Where uploaded files live. The rest of the app only sees this interface, so local disk can be
 * swapped for an S3-compatible bucket without touching routes. Keys are `<userId>/<uuid>`.
 */
export interface FileStore {
  put(key: string, source: AsyncIterable<Buffer>, options: PutOptions): Promise<StoredFile>;
  /** Open a file, optionally only bytes `start..end` (inclusive). */
  open(key: string, range?: { start: number; end: number }): Promise<OpenedFile>;
  delete(key: string): Promise<void>;
}

export const newStorageKey = (userId: string): string => `${userId}/${randomUUID()}`;

/** Files on the local disk, under one root directory. */
export function createLocalFileStore(root: string): FileStore {
  const base = resolve(root);

  /** Map a key to a path, refusing anything that could escape the root. */
  function pathFor(key: string): string {
    if (!/^[A-Za-z0-9-]{1,64}\/[A-Za-z0-9-]{1,64}$/.test(key)) throw new FileStoreError("not_found", "No such file.");
    const full = resolve(base, key);
    if (!full.startsWith(base + sep)) throw new FileStoreError("not_found", "No such file.");
    return full;
  }

  return {
    async put(key, source, options) {
      const dest = pathFor(key);
      await mkdir(dirname(dest), { recursive: true });
      // Write beside the destination, then rename: a failed upload never leaves a half-written file at the key.
      const temp = `${dest}.${randomUUID()}.part`;
      const hash = createHash("sha256");
      let bytes = 0;
      let first = true;

      async function* guarded(): AsyncGenerator<Buffer> {
        for await (const chunk of source) {
          if (first) {
            first = false;
            if (options.acceptHead && !options.acceptHead(chunk.subarray(0, 16))) {
              throw new FileStoreError("bad_type", "That file type is not supported.");
            }
          }
          bytes += chunk.length;
          if (bytes > options.maxBytes) throw new FileStoreError("too_large", "That file is too large.");
          hash.update(chunk);
          yield chunk;
        }
      }

      const out = createWriteStream(temp, { flags: "wx" });
      try {
        await pipeline(guarded, out);
        if (bytes === 0) throw new FileStoreError("bad_type", "That file is empty.");
        await rename(temp, dest);
      } catch (err) {
        // The stream may still be opening the file; wait for it to close, or the file could appear after the delete.
        out.destroy();
        if (!out.closed) await new Promise<void>((done) => out.once("close", () => done()));
        await rm(temp, { force: true });
        throw err;
      }
      return { bytes, sha256: hash.digest("hex") };
    },

    async open(key, range) {
      const path = pathFor(key);
      let size: number;
      try {
        size = (await stat(path)).size;
      } catch {
        throw new FileStoreError("not_found", "No such file.");
      }
      return { size, stream: createReadStream(path, range ? { start: range.start, end: range.end } : undefined) };
    },

    async delete(key) {
      await rm(pathFor(key), { force: true });
    },
  };
}
