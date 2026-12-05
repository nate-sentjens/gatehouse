import { fileURLToPath } from "node:url";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createPool, type Pool } from "./db/pool.js";
import { startExpirySweeper } from "./lib/inventory.js";
import { startWebhookWorker } from "./lib/webhooks.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

/** Wait for Postgres (compose healthcheck should already guarantee it). */
async function waitForDb(pool: Pool, attempts = 30): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (err) {
      if (i >= attempts) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, {
    max: config.dbPoolMax,
    waitMs: config.dbPoolWaitMs,
    statementTimeoutMs: config.dbStatementTimeoutMs,
  });
  const app = await buildApp({ config, pool });

  await waitForDb(pool);
  await migrate(pool, MIGRATIONS_DIR, { info: (m) => app.log.info(m) });
  await app.listen({ port: config.port, host: "0.0.0.0" });
  // R94 (D8): expire unpaid orders past their hold, every second.
  const stopSweeper = startExpirySweeper(pool, app.log);
  // R148–R150: background webhook delivery from the outbox.
  const stopWebhooks = startWebhookWorker(pool, app.log, {
    retryBaseSeconds: config.webhookRetryBaseSeconds,
    allowedHosts: config.webhookAllowedHosts,
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down");
    stopSweeper();
    await stopWebhooks();
    await app.close();
    await pool.end();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err: unknown) => {
  // Logger may not exist yet; write a single structured line without secrets.
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${JSON.stringify({ level: 60, msg: "startup failed", error: message })}\n`);
  process.exit(1);
});
