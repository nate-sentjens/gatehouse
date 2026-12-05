import type { Tx } from "../db/pool.js";
import { releaseSeatsOfOrders, releaseSeatsOfTickets } from "./seats.js";
import { isoMillis } from "./time.js";
import { lockTicketTypes } from "./inventory.js";
import { ORDER_COLUMNS, type OrderRow } from "./orders.js";
import { emitOrderEvent } from "./webhooks.js";
import { releaseRedemptions } from "./promo.js";

/**
 * F12: the event-cancel cascade (R69–R72, R213; SPEC §4 "Event cancellation
 * refunds"), inside the caller's transaction, after the event row is locked
 * FOR NO KEY UPDATE and seen not cancelled.
 *
 * Lock order: event (FOR NO KEY UPDATE, so inserts elsewhere whose foreign
 * key checks take FOR KEY SHARE on it don't block) → the event's live orders (id order) → their tickets →
 * ticket types (id order). Order cancel locks order → tickets → ticket types
 * too; pay, refunds and order creation take the event FOR SHARE first, so none of them can deadlock with this. The sweeper and the
 * create-time expiry lock ticket types first but take orders with SKIP
 * LOCKED, so they never wait on an order this holds. No org row lock is taken
 * (if one is ever added, it must come first, before the event).
 *
 * - Pending orders → `cancelled`; their holds go back (R71).
 * - Every ticket not already void → `void` with reason `event_cancelled`,
 *   checked-in ones included (R69), `refunded_cents` = price + fee + tax
 *   (R213, D34).
 * - Each paid / partially refunded order → `refunded`. If it refunds money,
 *   one `refunds` row, its `refund_tickets`, one `refund` ledger entry and
 *   one `order.refunded` webhook ({order, refund}) (R70). Free orders and
 *   tickets without an order get no ledger entry.
 * - The waitlist of every ticket type of the event is cleared (R71); freed
 *   units are not offered to anyone.
 */
export async function cancelEventCascade(
  tx: Tx,
  event: { id: string; org_id: string },
): Promise<void> {
  const { rows: orders } = await tx.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o
      WHERE o.event_id = $1 AND o.status IN ('pending', 'paid', 'partially_refunded')
      ORDER BY o.id FOR UPDATE`,
    [event.id],
  );
  await tx.query(
    `SELECT 1 FROM tickets WHERE event_id = $1 AND status <> 'void' ORDER BY id FOR UPDATE`,
    [event.id],
  );
  const { rows: types } = await tx.query<{ id: string }>(
    "SELECT id FROM ticket_types WHERE event_id = $1",
    [event.id],
  );
  await lockTicketTypes(
    tx,
    types.map((t) => t.id),
  );

  // A waitlist promotion that committed after the order SELECT above (it ran
  // under ticket-type locks we now hold, so it has committed or will wait and
  // then see `cancelled`) left a new order: pending, or paid when it was free.
  // Pick those up too (security review: free promotions were missed). Pay and
  // refund take the event FOR SHARE first, so neither can hold one. SKIP
  // LOCKED: an order cancel holding one waits on our ticket-type locks and
  // then cancels it itself.
  const known = orders.map((o) => o.id);
  const { rows: late } = await tx.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o
      WHERE o.event_id = $1 AND o.status IN ('pending', 'paid', 'partially_refunded')
        AND NOT (o.id = ANY($2::uuid[]))
      ORDER BY o.id FOR UPDATE SKIP LOCKED`,
    [event.id, known],
  );
  orders.push(...late);

  // R71: pending orders (expired or not yet swept) release their holds.
  const pending = orders.filter((o) => o.status === "pending").map((o) => o.id);
  if (pending.length > 0) {
    await tx.query(
      `UPDATE ticket_types t SET held_count = t.held_count - x.q
         FROM (SELECT ticket_type_id, sum(quantity)::int AS q FROM order_items
                WHERE order_id = ANY($1::uuid[]) GROUP BY ticket_type_id) x
        WHERE t.id = x.ticket_type_id`,
      [pending],
    );
    // An order past its hold that the sweeper hasn't reached yet is recorded as
    // expired, like the sweeper would; the rest are cancelled.
    await tx.query(
      `UPDATE orders SET status = CASE WHEN expires_at <= clock_timestamp()
                                       THEN 'expired' ELSE 'cancelled' END
        WHERE id = ANY($1::uuid[])`,
      [pending],
    );
    // R199: pending orders end unpaid, so their promo redemptions are released
    // (after the ticket-type locks: types → promo codes).
    await releaseRedemptions(tx, pending);
    await releaseSeatsOfOrders(tx, pending); // R222
  }

  // R69, R213: void every remaining ticket, recording what it pays back.
  const { rows: voided } = await tx.query<{
    id: string;
    order_id: string | null;
    ticket_type_id: string;
    refunded_cents: number;
  }>(
    `UPDATE tickets SET status = 'void', voided_at = now(), void_reason = 'event_cancelled',
            refunded_cents = price_paid_cents + fee_cents + tax_cents
      WHERE event_id = $1 AND status <> 'void'
      RETURNING id, order_id, ticket_type_id, refunded_cents`,
    [event.id],
  );
  await releaseSeatsOfTickets(
    tx,
    voided.map((t) => t.id),
  ); // R222
  if (voided.length > 0) {
    await tx.query(
      `UPDATE ticket_types t SET sold_count = t.sold_count - x.n
         FROM (SELECT ticket_type_id, count(*)::int AS n FROM tickets
                WHERE id = ANY($1::uuid[]) GROUP BY ticket_type_id) x
        WHERE t.id = x.ticket_type_id`,
      [voided.map((t) => t.id)],
    );
  }

  // R70: per paid order, one refund (if any money goes back) and a webhook.
  const paid = orders.filter((o) => o.status === "paid" || o.status === "partially_refunded");
  for (const order of paid) {
    const mine = voided.filter((t) => t.order_id === order.id);
    const amount = mine.reduce((sum, t) => sum + Number(t.refunded_cents), 0);
    const { rows: updated } = await tx.query<OrderRow>(
      `UPDATE orders o SET status = 'refunded' WHERE o.id = $1 RETURNING ${ORDER_COLUMNS}`,
      [order.id],
    );
    if (amount === 0) continue; // free order: void only (SPEC §4)
    const { rows: refunds } = await tx.query<{ id: string; created_at: Date }>(
      `INSERT INTO refunds (order_id, org_id, amount_cents, reason)
       VALUES ($1, $2, $3, 'event_cancelled') RETURNING id, created_at`,
      [order.id, order.org_id, amount],
    );
    const refund = refunds[0]!;
    const ids = mine.map((t) => t.id).sort();
    await tx.query(
      "INSERT INTO refund_tickets (refund_id, ticket_id) SELECT $1, unnest($2::uuid[])",
      [refund.id, ids],
    );
    await tx.query(
      `INSERT INTO ledger_entries (org_id, order_id, refund_id, type, amount_cents)
       VALUES ($1, $2, $3, 'refund', $4)`,
      [order.org_id, order.id, refund.id, amount],
    );
    await emitOrderEvent(tx, "order.refunded", updated[0]!, {
      refund: {
        id: refund.id,
        order_id: order.id,
        ticket_ids: ids,
        amount_cents: amount,
        created_at: isoMillis(refund.created_at),
      },
    });
  }

  // R71: clear the waitlist; nobody is promoted from a cancelled event.
  await tx.query(
    `DELETE FROM waitlist_entries w USING ticket_types t
      WHERE w.ticket_type_id = t.id AND t.event_id = $1`,
    [event.id],
  );
}
