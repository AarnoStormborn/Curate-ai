import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type Database from "better-sqlite3";

export interface BackupResult {
  dir: string;
  database: string;
  filesCopied: boolean;
  pruned: string[];
}

const PREFIX = "curate-backup-";
const stamp = (d: Date): string => d.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");

/**
 * A consistent copy of the database (SQLite's online backup, safe while the server runs) plus the
 * uploaded files, in a new timestamped folder. Older backups beyond `keep` are removed.
 * The folder must be outside the files directory, or a backup would contain every earlier backup.
 */
export async function backup(db: Database.Database, opts: { into: string; filesDir: string; keep: number; now?: Date }): Promise<BackupResult> {
  const into = resolve(opts.into);
  const files = resolve(opts.filesDir);
  if (into === files || into.startsWith(files + sep)) throw new Error("Choose a backup folder outside the files folder.");
  const dir = join(into, `${PREFIX}${stamp(opts.now ?? new Date())}`);
  if (existsSync(dir)) throw new Error(`${dir} already exists.`);
  await mkdir(dir, { recursive: true });
  const database = join(dir, "curate.db");
  try {
    await db.backup(database);
    const filesCopied = existsSync(files);
    if (filesCopied) await cp(files, join(dir, "files"), { recursive: true });
    await writeFile(join(dir, "MANIFEST.txt"), `Curate AI backup\ncreated: ${(opts.now ?? new Date()).toISOString()}\ncontains: curate.db${filesCopied ? ", files/" : ""}\nrestore: stop the server, put curate.db at DATABASE_PATH and files/ at FILES_DIR, start the server.\n`);
    const old = (await readdir(into)).filter((n) => n.startsWith(PREFIX)).sort().reverse().slice(Math.max(opts.keep, 1));
    for (const n of old) await rm(join(into, n), { recursive: true, force: true });
    return { dir, database, filesCopied, pruned: old };
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
