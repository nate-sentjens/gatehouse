import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "./pool.js";

/** Arbitrary constant: serialises concurrent migrators (e.g. two app replicas). */
const MIGRATION_LOCK_KEY = 72_271_205;

export interface MigrationLogger {
  info(msg: string): void;
}

/**
 * Apply every `migrations/NNN_*.sql` file not yet recorded, in name order.
 * Each file runs in its own transaction while holding an advisory lock.
 */
export async function migrate(pool: Pool, dir: string, log: MigrationLogger): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
        (r) => r.name,
      ),
    );
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
      log.info(`migration applied: ${file}`);
      applied.push(file);
    }
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
  }
  return applied;
}
