import type { D1Database } from "@cloudflare/workers-types";

export type DB = D1Database;
type Value = string | number | null;

export const stmt = (db: DB, sql: string, ...v: Value[]) => db.prepare(sql).bind(...v);
export const get = <T>(db: DB, sql: string, ...v: Value[]): Promise<T | null> => stmt(db, sql, ...v).first<T>();
export const all = async <T>(db: DB, sql: string, ...v: Value[]): Promise<T[]> => (await stmt(db, sql, ...v).all<T>()).results;
/** Returns the number of rows changed. */
export const run = async (db: DB, sql: string, ...v: Value[]): Promise<number> => (await stmt(db, sql, ...v).run()).meta.changes;
