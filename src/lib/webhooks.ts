import { createHmac } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Pool, Queryable } from "../db/pool.js";
import type { WebhookEventType } from "../schemas/common.js";
import { type OrderRow, type TicketRow, itemsByOrder, orderView, ticketView } from "./orders.js";
import { type Resolver, parseWebhookUrl, resolveForDelivery, systemResolver } from "./ssrf.js";
import { isoMillis } from "./time.js";

/**
 * F11 webhooks (R144–R150) as a transactional outbox.
 *
 * `emitWebhookEvent` runs inside the triggering action's transaction: one
 * `webhook_events` row (its id is the payload `id`, stable across retries,
 * R145) and one `webhook_deliveries` row per subscribed webhook (unique per
 * (webhook, event): exactly one logical delivery, R150). If the action rolls
 * back, nothing is sent; if the app restarts, pending deliveries survive.
 *
 * Lead-scoped webhooks (R185, R186, D28) get a delivery only if their creator
 * leads the event at fire time: the event's team is in the subtree of a team
 * where the creator is `lead` (equivalently, a team on the path from the
 * event's team to the root).
 *
 * The worker (`startWebhookWorker`) leases due deliveries with
 * `FOR UPDATE SKIP LOCKED`, sends them outside any transaction (R148), and
 * records one `webhook_attempts` row per HTTP attempt (R143).
 */

export const MAX_ATTEMPTS = 5;
export const ATTEMPT_TIMEOUT_MS = 5000;
/** A leased delivery that isn't finished within this window is retried. */
const LEASE_SECONDS = 30;
const BATCH = 20;
/** Concurrent sends per process; each holds no DB connection while waiting. */
const MAX_IN_FLIGHT = 50;

export interface EmitInput {
  orgId: string;
  /** The event (resource) the action belongs to; scopes lead webhooks. */
  eventId: string | null;
  type: WebhookEventType;
  data: Record<string, unknown>;
}

/** R150: record the action and its deliveries in the caller's transaction. */
export async function emitWebhookEvent(tx: Queryable, input: EmitInput): Promise<void> {
  await tx.query(
    `WITH ev AS (
       INSERT INTO webhook_events (org_id, event_id, type, data)
       VALUES ($1, $2, $3, $4::jsonb)
       RETURNING id
     ),
     path (id, lvl) AS (
       -- The event's team and its ancestors: leads of any of them lead the event.
       WITH RECURSIVE up (id, lvl) AS (
         SELECT e.team_id, 1 FROM events e WHERE e.id = $2 AND e.team_id IS NOT NULL
         UNION ALL
         SELECT t.parent_team_id, up.lvl + 1 FROM teams t JOIN up ON t.id = up.id
          WHERE t.parent_team_id IS NOT NULL AND up.lvl < 32
       )
       SELECT id, lvl FROM up
     )
     INSERT INTO webhook_deliveries (webhook_id, event_id)
     SELECT w.id, ev.id FROM webhooks w, ev
      WHERE w.org_id = $1 AND $3 = ANY (w.events)
        -- An org-wide webhook stops when its creator leaves the org.
        AND ((w.scope = 'org' AND (w.created_by IS NULL OR EXISTS (
              SELECT 1 FROM memberships m WHERE m.org_id = w.org_id AND m.user_id = w.created_by)))
             OR EXISTS (
              SELECT 1 FROM team_members tm JOIN path ON path.id = tm.team_id
               WHERE tm.org_id = w.org_id AND tm.user_id = w.created_by AND tm.role = 'lead'
                 AND w.scope = 'lead'))`,
    [input.orgId, input.eventId, input.type, JSON.stringify(input.data)],
  );
}

/** R146, R240: a ticket as the API returns it, but never with its code. */
export function webhookTicketView(row: TicketRow) {
  const { code: _code, ...rest } = ticketView(row);
  return rest;
}

/**
 * R144, SPEC §4 "Webhook `data` per type": `order.paid` → `{order}`,
 * `order.refunded` → `{order, refund}`. Order views carry no codes.
 */
export async function emitOrderEvent(
  tx: Queryable,
  type: "order.paid" | "order.refunded",
  order: OrderRow,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const items = await itemsByOrder(tx, [order.id]);
  await emitWebhookEvent(tx, {
    orgId: order.org_id,
    eventId: order.event_id,
    type,
    data: { order: orderView(order, items.get(order.id) ?? []), ...extra },
  });
}

/** R145: the body, built once per attempt from the stored event. */
export function payloadBody(ev: {
  id: string;
  type: string;
  created_at: Date;
  data: unknown;
}): string {
  return JSON.stringify({
    id: ev.id,
    type: ev.type,
    created_at: isoMillis(ev.created_at),
    data: ev.data,
  });
}

/** R147: `sha256=<hex>` of HMAC-SHA256(`timestamp.raw_body`). */
export function signature(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** R149: wait `base × 2^(attempt − 1)` seconds after a failed attempt. */
export function backoffSeconds(base: number, attempt: number): number {
  return base * 2 ** (attempt - 1);
}

/** R149: 2xx is success; any other status, a redirect, or no response is a failure. */
export function isSuccess(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

interface Due {
  id: string;
  webhook_id: string;
  attempt: number;
  url: string;
  secret: string;
  event_id: string;
  type: string;
  data: unknown;
  event_created_at: Date;
}

export interface WorkerOptions {
  retryBaseSeconds: number;
  allowedHosts: string[];
  resolve?: Resolver;
}

/**
 * One POST, never following redirects (R149), with a 5 s budget for the
 * whole exchange. Connects to the address that passed the SSRF check
 * (pinned), keeping the original Host header and TLS server name. Returns
 * the status code, or null when there was no response.
 */
export async function sendOnce(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  opts: { allowedHosts: string[]; resolve?: Resolver },
): Promise<{ status: number | null; error?: string }> {
  // R149: the 5 s budget covers DNS, connect and response.
  const deadline = Date.now() + ATTEMPT_TIMEOUT_MS;
  const target = parseWebhookUrl(rawUrl, opts.allowedHosts);
  if (!target) return { status: null, error: "invalid url" };
  const ip = await Promise.race([
    resolveForDelivery(target, opts.resolve ?? systemResolver),
    new Promise<null>((r) => setTimeout(() => r(null), ATTEMPT_TIMEOUT_MS).unref()),
  ]);
  if (!ip) return { status: null, error: "blocked, unresolvable or slow host" };
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { status: null, error: "timeout" };
  const { url } = target;
  const isHttps = url.protocol === "https:";
  const lib = isHttps ? https : http;
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: { status: number | null; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const req = lib.request(
      {
        host: ip,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: {
          ...headers,
          host: url.host,
          "content-length": Buffer.byteLength(body).toString(),
        },
        ...(isHttps ? { servername: target.host } : {}),
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? null;
        res.resume(); // drain; the body is ignored
        res.on("end", () => done({ status }));
        res.on("error", () => done({ status }));
      },
    );
    const timer = setTimeout(() => {
      req.destroy(new Error("timeout"));
      done({ status: null, error: "timeout" });
    }, remaining);
    req.on("error", (err) => done({ status: null, error: err.message }));
    req.end(body);
  });
}

/**
 * Lease up to `limit` due deliveries and push the lease out. The attempt
 * number advances only if the previous attempt was recorded: a lease that
 * expired without a record (crash or restart mid-send) is retried under the
 * same number, so R149's 5 attempts and R143's list stay exact.
 */
async function leaseDue(pool: Pool, limit: number): Promise<Due[]> {
  const { rows } = await pool.query<Due>(
    `WITH due AS (
       SELECT d.id,
              CASE WHEN d.attempts = 0 OR EXISTS (
                     SELECT 1 FROM webhook_attempts a
                      WHERE a.delivery_id = d.id AND a.attempt = d.attempts)
                   THEN d.attempts + 1 ELSE d.attempts END AS next
         FROM webhook_deliveries d
        WHERE d.state = 'pending' AND d.next_attempt_at <= now()
        ORDER BY d.next_attempt_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED
     )
     UPDATE webhook_deliveries d
        SET attempts = due.next,
            next_attempt_at = now() + make_interval(secs => $3)
       FROM due, webhooks w, webhook_events e
      WHERE d.id = due.id AND due.next <= $1 AND w.id = d.webhook_id AND e.id = d.event_id
     RETURNING d.id, d.webhook_id, d.attempts AS attempt, w.url, w.secret,
               e.id AS event_id, e.type, e.data, e.created_at AS event_created_at`,
    [MAX_ATTEMPTS, limit, LEASE_SECONDS],
  );
  return rows;
}

async function deliver(pool: Pool, d: Due, opts: WorkerOptions): Promise<void> {
  const body = payloadBody({
    id: d.event_id,
    type: d.type,
    created_at: d.event_created_at,
    data: d.data,
  });
  const ts = Math.floor(Date.now() / 1000);
  const result = await sendOnce(
    d.url,
    body,
    {
      "content-type": "application/json",
      "user-agent": "Gatehouse-Webhooks/1",
      "x-gatehouse-timestamp": String(ts),
      "x-gatehouse-signature": signature(d.secret, ts, body),
    },
    opts,
  );
  const ok = isSuccess(result.status);
  const last = d.attempt >= MAX_ATTEMPTS;
  // R150: one record per attempt number; only the sender that records it moves
  // the state, and only while this attempt is still the current, pending one,
  // so a stale sender can never overwrite a newer result. A deleted webhook
  // cascades away its deliveries: nothing matches (R142).
  await pool.query(
    `WITH a AS (
       INSERT INTO webhook_attempts (delivery_id, webhook_id, attempt, status_code, error)
       SELECT d.id, d.webhook_id, $2, $3, $4 FROM webhook_deliveries d
        WHERE d.id = $1 AND d.attempts = $2 AND d.state = 'pending'
       ON CONFLICT (delivery_id, attempt) DO NOTHING
       RETURNING delivery_id
     )
     UPDATE webhook_deliveries d
        SET state = $5, next_attempt_at = now() + make_interval(secs => $6)
       FROM a
      WHERE d.id = a.delivery_id AND d.attempts = $2 AND d.state = 'pending'`,
    [
      d.id,
      d.attempt,
      result.status,
      result.error ?? null,
      ok ? "succeeded" : last ? "failed" : "pending",
      ok || last ? 0 : backoffSeconds(opts.retryBaseSeconds, d.attempt),
    ],
  );
}

/** One pass for tests and tools: lease, then send in parallel and wait. */
export async function runWebhookPass(pool: Pool, opts: WorkerOptions): Promise<number> {
  const due = await leaseDue(pool, BATCH);
  await Promise.all(due.map((d) => deliver(pool, d, opts)));
  return due.length;
}

/**
 * R148: deliveries run in the background, never in the request path. Each
 * tick leases what fits under MAX_IN_FLIGHT and sends without waiting, so a
 * slow receiver (up to the 5 s timeout) never holds up other deliveries.
 */
export function startWebhookWorker(
  pool: Pool,
  log: { error: (obj: object, msg: string) => void },
  opts: WorkerOptions,
  intervalMs = 200,
): () => Promise<void> {
  let leasing = false;
  let inFlight = 0;
  let stopped = false;
  const timer = setInterval(() => {
    const room = MAX_IN_FLIGHT - inFlight;
    if (stopped || leasing || room <= 0) return;
    leasing = true;
    leaseDue(pool, Math.min(room, BATCH))
      .then((due) => {
        for (const d of due) {
          inFlight += 1;
          deliver(pool, d, opts)
            .catch((err: unknown) => log.error({ err }, "webhook delivery failed"))
            .finally(() => {
              inFlight -= 1;
            });
        }
      })
      .catch((err: unknown) => log.error({ err }, "webhook lease failed"))
      .finally(() => {
        leasing = false;
      });
  }, intervalMs);
  timer.unref();
  // On shutdown, let in-flight sends finish and record (each is bounded by the
  // 5 s budget) before the pool closes; anything cut off is re-sent under the
  // same attempt number once its lease expires.
  return async () => {
    stopped = true;
    clearInterval(timer);
    const until = Date.now() + ATTEMPT_TIMEOUT_MS + 2000;
    while ((inFlight > 0 || leasing) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
    }
  };
}
