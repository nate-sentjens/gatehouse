import pg from "pg";

// int8 (bigint, identity `seq`, money sums) as JS numbers: all values stay far below 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export type Pool = pg.Pool;
export type Queryable = pg.Pool | pg.PoolClient;
export type Tx = pg.PoolClient;

export interface PoolLimits {
  /** Most connections the app opens (default 20). */
  max?: number;
  /** How long a request waits for a free connection before 503 (default 3 s). */
  waitMs?: number;
  /** Server-side cap on one statement, lock waits included (default 10 s). */
  statementTimeoutMs?: number;
}

/**
 * Overload behaviour (R154, D21): the pool is bounded; a request that can't get
 * a connection within `waitMs`, or whose statement runs past
 * `statementTimeoutMs`, fails fast as 503 with Retry-After (http/errors.ts)
 * instead of queueing without limit.
 */
export function createPool(connectionString: string, limits: PoolLimits = {}): Pool {
  return new pg.Pool({
    connectionString,
    max: limits.max ?? 20,
    connectionTimeoutMillis: limits.waitMs ?? 3000,
    statement_timeout: limits.statementTimeoutMs ?? 10_000,
    idleTimeoutMillis: 30_000,
  });
}

/** Postgres errors worth retrying the whole transaction for. */
const RETRYABLE = new Set(["40001", "40P01"]); // serialization_failure, deadlock_detected

/**
 * Run `fn` in one transaction (CLAUDE.md: multi-step writes run in one
 * transaction). Retries on serialization failures and deadlocks.
 */
export async function withTx<T>(pool: Pool, fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      const code = (err as { code?: string }).code;
      if (attempt < attempts && code !== undefined && RETRYABLE.has(code)) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}

/** Postgres error code for a constraint violation, if `err` is one. */
export function pgErrorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown })?.code;
  return typeof code === "string" ? code : undefined;
}

/** Name of the violated constraint, if any. */
export function pgConstraint(err: unknown): string | undefined {
  const c = (err as { constraint?: unknown })?.constraint;
  return typeof c === "string" ? c : undefined;
}
