import { type Pool, type Tx, withTx } from "../db/pool.js";
import { releaseSeatsOfOrders } from "./seats.js";
import { promoteWaitlist } from "./waitlist.js";
import { releaseRedemptions } from "./promo.js";

/**
 * Inventory holds and expiry (R67, R80, R82, R94; D8, D17).
 *
 * `ticket_types.held_count` counts units in pending orders, including orders
 * past `expires_at` that nobody has released yet. So:
 * - Reads never lock or write. They compute live holds (unexpired pending
 *   orders) in SQL: `LIVE_HELD_SQL`.
 * - Every inventory write starts with `lockAndReleaseExpiredHolds`, so the
 *   counters it checks count only live holds.
 * - The sweeper (`sweepExpiredOrders`, every second) expires the rest.
 */

/**
 * Units of ticket type `t` held by pending orders that haven't expired. It
 * goes through the partial index on pending orders, so it scans only open holds.
 */
export const LIVE_HELD_SQL = `COALESCE((
  SELECT sum(i.quantity)::int FROM orders o JOIN order_items i ON i.order_id = o.id
   WHERE o.status = 'pending' AND o.expires_at > now()
     AND o.event_id = t.event_id AND i.ticket_type_id = t.id), 0)`;

/**
 * Lock order for inventory (D17): every transaction that changes held or sold
 * counts locks the ticket-type rows it touches in id order *before* it changes
 * any of them, and before it waits on any other ticket-type lock. Create,
 * quantity PATCH, pay, cancel and the sweeper all follow it, so they can't
 * deadlock on each other.
 */
export async function lockTicketTypes(tx: Tx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx.query("SELECT 1 FROM ticket_types WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [
    ids,
  ]);
}

/** Pay and cancel: lock the ticket types of one order, in id order. */
export async function lockOrderTicketTypes(tx: Tx, orderId: string): Promise<void> {
  const { rows } = await tx.query<{ id: string }>(
    "SELECT ticket_type_id AS id FROM order_items WHERE order_id = $1",
    [orderId],
  );
  await lockTicketTypes(
    tx,
    rows.map((r) => r.id),
  );
}

/**
 * Mark the given pending, past-expiry orders `expired` and return their units
 * to `held_count`. The caller must hold the orders' row locks and the row
 * locks of all their ticket types. Returns the ids that were expired (F9 will
 * promote the waitlist from these).
 */
export async function expireOrders(tx: Tx, orderIds: string[], asOf: Date): Promise<string[]> {
  if (orderIds.length === 0) return [];
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE orders SET status = 'expired'
      WHERE id = ANY($1::uuid[]) AND status = 'pending' AND expires_at <= $2
      RETURNING id`,
    [orderIds, asOf],
  );
  const expired = rows.map((r) => r.id);
  if (expired.length > 0) {
    await tx.query(
      `UPDATE ticket_types t SET held_count = t.held_count - x.q
         FROM (SELECT ticket_type_id, sum(quantity)::int AS q FROM order_items
                WHERE order_id = ANY($1::uuid[]) GROUP BY ticket_type_id) x
        WHERE t.id = x.ticket_type_id`,
      [expired],
    );
    // R199: an order that expires unpaid releases its promo redemption.
    await releaseRedemptions(tx, expired);
    await releaseSeatsOfOrders(tx, expired); // R222, D35
    // R120, R122: each released unit goes to the waitlist first (F9).
    await promoteWaitlist(tx, await ticketTypesOf(tx, expired));
  }
  return expired;
}

/**
 * R154: "order `o` has a line for one of the ticket types in $1". It is
 * written so the planner starts from the few expired pending orders (partial
 * index) and probes `order_items` by primary key for each, instead of scanning
 * every order line of a busy ticket type.
 */
const HOLDS_ANY_OF_PARAM1 = `EXISTS (SELECT 1 FROM unnest($1::uuid[]) AS want(id)
  JOIN order_items i ON i.order_id = o.id AND i.ticket_type_id = want.id)`;

/**
 * R95: the wall clock after a lock was granted. Postgres `now()` is the
 * transaction's start time, so an expiry or sales-window predicate evaluated
 * after waiting on a lock must use this instead. Lock-free reads keep `now()`.
 */
export async function clockAfterLock(tx: Tx): Promise<Date> {
  const { rows } = await tx.query<{ t: Date }>("SELECT clock_timestamp() AS t");
  return rows[0]!.t;
}

/** Ticket types held by the given orders (no locks). */
async function ticketTypesOf(tx: Tx, orderIds: string[]): Promise<string[]> {
  if (orderIds.length === 0) return [];
  const { rows } = await tx.query<{ id: string }>(
    "SELECT DISTINCT ticket_type_id AS id FROM order_items WHERE order_id = ANY($1::uuid[])",
    [orderIds],
  );
  return rows.map((r) => r.id);
}

/**
 * P1: the entry point for an inventory write on `ticketTypeIds`. It locks
 * those ticket types, plus every other type held by their past-due pending
 * orders, all in id order. Then it expires those orders and returns their
 * units, so the caller's counters count only live holds.
 * - `SKIP LOCKED` on the orders leaves alone an order that a concurrent pay
 *   or cancel holds. That transaction settles it, and pay refuses an expired
 *   order before it takes any ticket-type lock.
 * - An order that expired after the lock set was computed and holds a type
 *   outside it is left for the sweeper.
 */
export async function lockAndReleaseExpiredHolds(tx: Tx, ticketTypeIds: string[]): Promise<void> {
  if (ticketTypeIds.length === 0) return;
  const { rows: due } = await tx.query<{ id: string }>(
    `SELECT o.id FROM orders o
      WHERE o.status = 'pending' AND o.expires_at <= clock_timestamp() AND ${HOLDS_ANY_OF_PARAM1}`,
    [ticketTypeIds],
  );
  const lockSet = [
    ...new Set([
      ...ticketTypeIds,
      ...(await ticketTypesOf(
        tx,
        due.map((r) => r.id),
      )),
    ]),
  ];
  await lockTicketTypes(tx, lockSet);
  const asOf = await clockAfterLock(tx);
  const { rows } = await tx.query<{ id: string }>(
    `SELECT o.id FROM orders o
      WHERE o.status = 'pending' AND o.expires_at <= $3
        AND ${HOLDS_ANY_OF_PARAM1}
        AND NOT EXISTS (SELECT 1 FROM order_items i
                         WHERE i.order_id = o.id AND NOT (i.ticket_type_id = ANY($2::uuid[])))
      ORDER BY o.id
      FOR UPDATE SKIP LOCKED`,
    [ticketTypeIds, lockSet, asOf],
  );
  await expireOrders(
    tx,
    rows.map((r) => r.id),
    asOf,
  );
}

/**
 * One sweep: expire up to `batch` orders past their hold. It picks the
 * candidates without locks, locks their ticket types in id order, and only
 * then locks the orders (`SKIP LOCKED`). So it never holds an order lock while
 * it waits for a ticket type. Returns how many it expired.
 */
export async function sweepExpiredOrders(pool: Pool, batch = 200): Promise<number> {
  return withTx(pool, async (tx) => {
    const { rows: candidates } = await tx.query<{ id: string }>(
      `SELECT id FROM orders WHERE status = 'pending' AND expires_at <= clock_timestamp()
        ORDER BY expires_at LIMIT $1`,
      [batch],
    );
    if (candidates.length === 0) return 0;
    const ids = candidates.map((r) => r.id);
    await lockTicketTypes(tx, await ticketTypesOf(tx, ids));
    const asOf = await clockAfterLock(tx);
    const { rows } = await tx.query<{ id: string }>(
      `SELECT id FROM orders WHERE id = ANY($1::uuid[]) AND status = 'pending' AND expires_at <= $2
        ORDER BY id FOR UPDATE SKIP LOCKED`,
      [ids, asOf],
    );
    const expired = await expireOrders(
      tx,
      rows.map((r) => r.id),
      asOf,
    );
    return expired.length;
  });
}

/** Prune about once a minute (sessions and login_failures have no time index). */
const PRUNE_EVERY_TICKS = 60;

/**
 * Retention: login failures older than an hour (the lockout window is shorter),
 * idempotency keys past their 48 h window and sessions that have
 * expired or been revoked are deleted (at most `batch` rows each per tick).
 */
export async function pruneStaleRows(pool: Pool, batch = 500): Promise<void> {
  await pool.query(
    `DELETE FROM idempotency_keys WHERE ctid IN (
       SELECT ctid FROM idempotency_keys WHERE created_at < now() - interval '48 hours' LIMIT $1)`,
    [batch],
  );
  await pool.query(
    `DELETE FROM sessions WHERE ctid IN (
       SELECT ctid FROM sessions WHERE expires_at < now() OR revoked_at IS NOT NULL LIMIT $1)`,
    [batch],
  );
  await pool.query(
    `DELETE FROM login_failures WHERE ctid IN (
       SELECT ctid FROM login_failures WHERE created_at < now() - interval '1 hour' LIMIT $1)`,
    [batch],
  );
}

/** R94: the sweeper runs every second until stopped. Failures are logged and retried next tick. */
export function startExpirySweeper(
  pool: Pool,
  log: { error: (obj: object, msg: string) => void },
  intervalMs = 1000,
): () => void {
  let running = false;
  let tick = 0;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick += 1;
    sweepExpiredOrders(pool)
      .then(() => (tick % PRUNE_EVERY_TICKS === 0 ? pruneStaleRows(pool) : undefined))
      .catch((err: unknown) => log.error({ err }, "expiry sweep failed"))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** R66, R79 (SPEC §4 "Sales window boundaries"): open iff started, not ended, and the event hasn't started. */
export function salesOpen(
  now: Date,
  salesStart: Date | null,
  salesEnd: Date | null,
  eventStartsAt: Date,
): boolean {
  if (salesStart && now < salesStart) return false;
  if (salesEnd && now >= salesEnd) return false;
  return now < eventStartsAt;
}
