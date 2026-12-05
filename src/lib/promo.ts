import type { Queryable, Tx } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { isoMillis, isoSeconds } from "./time.js";

/**
 * F21 promo codes (delta-2: R188–R202, R206; D33 as amended by review #10).
 *
 * A redemption row exists only while its order is live (pending, or paid at
 * any point), with a plain UNIQUE (promo_code_id, user_id). `redemptions` on
 * the code counts those rows and only moves under the code's row lock:
 * - redeem (order create): lock the code, release this code's redemptions of
 *   expired-but-unswept orders, 409 already_used if the user still has one,
 *   then a conditional increment (0 rows → 409 exhausted), then the row.
 * - release (unpaid cancel, expiry by the sweeper or lazily, event cancel):
 *   DELETE … RETURNING, and decrement by what was actually deleted, so two
 *   releasers never double-decrement. Refunds never release.
 * Lock order: idempotency key → ticket types (sorted) → promo codes (sorted).
 */

export const INVALID_PROMO_MESSAGE = "This promo code is not valid for this order";

export interface PromoRow {
  id: string;
  event_id: string;
  code: string;
  discount_type: "percent" | "amount";
  discount_value: number;
  max_redemptions: number | null;
  ticket_type_ids: string[];
  starts_at: Date | null;
  ends_at: Date | null;
  active: boolean;
  redemptions: number;
  created_at: Date;
  seq: number;
}

export const PROMO_COLUMNS =
  "p.id, p.event_id, p.code, p.discount_type, p.discount_value, p.max_redemptions, " +
  "p.ticket_type_ids, p.starts_at, p.ends_at, p.active, p.redemptions, p.created_at, p.seq";

/** `promo_code` shape (R188): every field plus id, redemptions, created_at. */
export function promoView(r: PromoRow) {
  return {
    id: r.id,
    event_id: r.event_id,
    code: r.code,
    discount_type: r.discount_type,
    discount_value: r.discount_value,
    max_redemptions: r.max_redemptions,
    ticket_type_ids: r.ticket_type_ids,
    starts_at: isoSeconds(r.starts_at),
    ends_at: isoSeconds(r.ends_at),
    active: r.active,
    redemptions: r.redemptions,
    created_at: isoMillis(r.created_at),
  };
}

/** R206: per-ticket discount; fees are never discounted (R205). */
export function unitDiscount(
  promo: Pick<PromoRow, "discount_type" | "discount_value">,
  priceCents: number,
): number {
  if (promo.discount_type === "percent") {
    return Math.floor((priceCents * promo.discount_value) / 100);
  }
  return Math.min(promo.discount_value, priceCents);
}

/** R193: empty `ticket_type_ids` means every ticket type of the event. */
export function appliesTo(promo: Pick<PromoRow, "ticket_type_ids">, ticketTypeId: string): boolean {
  return promo.ticket_type_ids.length === 0 || promo.ticket_type_ids.includes(ticketTypeId);
}

/** R196: usable now for at least one of these ticket types. */
export function usable(
  promo: Pick<PromoRow, "active" | "starts_at" | "ends_at" | "ticket_type_ids">,
  ticketTypeIds: string[],
  now: Date,
): boolean {
  if (!promo.active) return false;
  if (promo.starts_at && now < promo.starts_at) return false;
  if (promo.ends_at && now >= promo.ends_at) return false;
  return ticketTypeIds.some((id) => appliesTo(promo, id));
}

/**
 * R196: the code for this event, usable for these ticket types, else 400
 * invalid_promo_code with one fixed message for all four cases.
 */
export async function findUsablePromo(
  db: Queryable,
  eventId: string,
  code: string,
  ticketTypeIds: string[],
  forUpdate = false,
): Promise<PromoRow> {
  const { rows } = await db.query<PromoRow & { now: Date }>(
    `SELECT ${PROMO_COLUMNS}, clock_timestamp() AS now FROM promo_codes p
      WHERE p.event_id = $1 AND p.code = $2${forUpdate ? " FOR UPDATE" : ""}`,
    [eventId, code.toUpperCase()],
  );
  const promo = rows[0];
  if (!promo || !usable(promo, ticketTypeIds, promo.now)) {
    throw errors.badRequest("invalid_promo_code", INVALID_PROMO_MESSAGE);
  }
  return promo;
}

/**
 * R197–R200: take one redemption of `promo` for `userId`, under the code's
 * row lock (the caller already holds its ticket-type locks). Order of 409s
 * (D33): already_used before exhausted. Returns the locked, re-validated code.
 */
export async function redeem(
  tx: Tx,
  eventId: string,
  code: string,
  ticketTypeIds: string[],
  userId: string,
): Promise<PromoRow> {
  const promo = await findUsablePromo(tx, eventId, code, ticketTypeIds, true);
  await releaseStaleRedemptions(tx, promo.id);
  const { rows: used } = await tx.query(
    "SELECT 1 FROM promo_redemptions WHERE promo_code_id = $1 AND user_id = $2",
    [promo.id, userId],
  );
  if (used.length > 0) {
    throw errors.conflict("promo_code_already_used", "You have already used this promo code");
  }
  const { rowCount } = await tx.query(
    `UPDATE promo_codes SET redemptions = redemptions + 1
      WHERE id = $1 AND (max_redemptions IS NULL OR redemptions < max_redemptions)`,
    [promo.id],
  );
  if (!rowCount) {
    throw errors.conflict("promo_code_exhausted", "This promo code has been used up");
  }
  return promo;
}

/**
 * Review #10: under the code's row lock (held by the caller), release this
 * code's redemptions of orders that are past `expires_at` but not yet swept,
 * so they don't count. The orders are locked `SKIP LOCKED`: one a pay or
 * cancel holds is left to that transaction (a pay that passed its expiry
 * check may still commit it as paid, keeping the redemption), and we never
 * wait on an order lock while holding ticket-type and code locks.
 */
export async function releaseStaleRedemptions(tx: Tx, promoId: string): Promise<void> {
  const { rows } = await tx.query<{ n: number }>(
    `WITH stale AS (
       SELECT o.id FROM orders o JOIN promo_redemptions r ON r.order_id = o.id
        WHERE r.promo_code_id = $1 AND o.status = 'pending' AND o.expires_at <= clock_timestamp()
        FOR UPDATE OF o SKIP LOCKED
     ),
     gone AS (
       DELETE FROM promo_redemptions WHERE order_id IN (SELECT id FROM stale) RETURNING 1
     )
     SELECT count(*)::int AS n FROM gone`,
    [promoId],
  );
  if (rows[0]!.n > 0) {
    await tx.query("UPDATE promo_codes SET redemptions = redemptions - $2 WHERE id = $1", [
      promoId,
      rows[0]!.n,
    ]);
  }
}

/** Record the redemption once the order exists (same transaction as `redeem`). */
export async function recordRedemption(
  tx: Tx,
  promoId: string,
  userId: string,
  orderId: string,
): Promise<void> {
  await tx.query(
    "INSERT INTO promo_redemptions (promo_code_id, user_id, order_id) VALUES ($1, $2, $3)",
    [promoId, userId, orderId],
  );
}

/**
 * R199: release the redemptions of these orders (expired or cancelled
 * unpaid). Locks the codes in id order, deletes the rows and decrements by
 * what was deleted, so a second releaser of the same order changes nothing.
 * The caller holds the orders' ticket-type locks (lock order: types → codes).
 */
export async function releaseRedemptions(tx: Tx, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const { rows: codes } = await tx.query<{ id: string }>(
    `SELECT DISTINCT promo_code_id AS id FROM promo_redemptions WHERE order_id = ANY($1::uuid[])`,
    [orderIds],
  );
  if (codes.length === 0) return;
  await tx.query("SELECT 1 FROM promo_codes WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [
    codes.map((c) => c.id),
  ]);
  await tx.query(
    `WITH gone AS (
       DELETE FROM promo_redemptions WHERE order_id = ANY($1::uuid[]) RETURNING promo_code_id
     )
     UPDATE promo_codes p SET redemptions = p.redemptions - x.n
       FROM (SELECT promo_code_id, count(*)::int AS n FROM gone GROUP BY promo_code_id) x
      WHERE p.id = x.promo_code_id`,
    [orderIds],
  );
}
