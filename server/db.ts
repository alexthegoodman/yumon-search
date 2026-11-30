// One Postgres dialect, two drivers: PGlite (embedded, a folder on disk) for local crawling,
// node-postgres when DATABASE_URL is set (the deployed database). Same SQL either way.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type Row = Record<string, any>;

export interface Db {
  query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  driver: "pglite" | "pg";
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

export async function openDb(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  let db: Db;
  if (url) {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: url, max: 8 });
    db = {
      driver: "pg",
      async query(sql, params) {
        return (await pool.query(sql, params as any[])).rows;
      },
      async exec(sql) {
        await pool.query(sql);
      },
      close: () => pool.end(),
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const dir = process.env.PGLITE_DIR ?? path.join(HERE, "..", "data", "pglite");
    await fs.mkdir(dir, { recursive: true });
    const lite = await PGlite.create(dir);
    db = {
      driver: "pglite",
      async query(sql, params) {
        return (await lite.query(sql, params)).rows as any[];
      },
      async exec(sql) {
        await lite.exec(sql);
      },
      close: () => lite.close(),
    };
  }
  await db.exec(await fs.readFile(path.join(HERE, "schema.sql"), "utf8"));
  return db;
}
