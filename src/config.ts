import { randomBytes } from "node:crypto";

/** Runtime configuration, read once from the environment (set in docker-compose.yml). */
export interface Config {
  port: number;
  databaseUrl: string;
  logLevel: string;
  /** R9, R80: how long a pending order holds inventory. */
  orderHoldSeconds: number;
  /** R9, R149: base delay for webhook retry backoff. */
  webhookRetryBaseSeconds: number;
  /** R9, R153: lowercased hostnames exempt from the private-address block. */
  webhookAllowedHosts: string[];
  /** Overload (R154): bounded DB pool, how long a request waits for a connection, statement cap. */
  dbPoolMax: number;
  dbPoolWaitMs: number;
  dbStatementTimeoutMs: number;
  /** Key that signs pagination cursors (R16). Random per process unless set. */
  cursorSecret: Buffer;
}

export class ConfigError extends Error {}

function intVar(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new ConfigError(`${name} must be a non-negative integer`);
  const value = Number(raw.trim());
  if (!Number.isSafeInteger(value) || value < min)
    throw new ConfigError(`${name} must be >= ${min}`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new ConfigError("DATABASE_URL is required");
  return {
    port: intVar(env, "PORT", 8080, 1),
    databaseUrl,
    logLevel: env.LOG_LEVEL?.trim() || "info",
    orderHoldSeconds: intVar(env, "ORDER_HOLD_SECONDS", 600, 1),
    webhookRetryBaseSeconds: intVar(env, "WEBHOOK_RETRY_BASE_SECONDS", 2, 0),
    webhookAllowedHosts: (env.WEBHOOK_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase().replace(/\.+$/, ""))
      .filter((h) => h.length > 0),
    dbPoolMax: intVar(env, "DB_POOL_MAX", 20, 1),
    dbPoolWaitMs: intVar(env, "DB_POOL_WAIT_MS", 3000, 1),
    dbStatementTimeoutMs: intVar(env, "DB_STATEMENT_TIMEOUT_MS", 10000, 1),
    cursorSecret: env.CURSOR_SECRET ? Buffer.from(env.CURSOR_SECRET, "utf8") : randomBytes(32),
  };
}
