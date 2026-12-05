import type { Tx } from "../db/pool.js";
import { ORDER_COLUMNS, type OrderRow, issueTickets, itemsByOrder, orderView } from "./orders.js";
import { priceUnit, unitTotal } from "./pricing.js";
import { emitOrderEvent, emitWebhookEvent } from "./webhooks.js";

/**
 * F9: waitlist promotion (R97, R120–R123; SPEC §4 rows 537–539, D34).
 *
 * Called inside every transaction that releases units (order cancel, expiry
 * by the sweeper or lazily, refund) while it holds the row locks of the
 * given ticket types. For each one, every free unit goes to the first person
 * in line as a pending 1-ticket order held for ORDER_HOLD_SECONDS (paid, with
 * its ticket, when the total is 0: R121). Because this runs in the releasing
 * transaction, a released unit is never on public sale while anyone waits
 * (R123), and each unit promotes exactly one person (R122).
 *
 * No promotion when the event isn't published or has started (row 537). The
 * status is read after the ticket-type locks, so it sees a committed event
 * cancel: the cascade holds those locks until it commits.
 */

let holdSeconds = 600;

/** Set once at startup from ORDER_HOLD_SECONDS. */
export function configureWaitlist(opts: { holdSeconds: number }): void {
  holdSeconds = opts.holdSeconds;
}

interface TypeState {
  id: string;
  event_id: string;
  org_id: string;
  price_cents: number;
  fee_cents: number;
  tax_rate_bps: number;
  seated: boolean;
  free_units: number;
  open: boolean;
}

export async function promoteWaitlist(tx: Tx, ticketTypeIds: string[]): Promise<void> {
  if (ticketTypeIds.length === 0) return;
  const { rows: types } = await tx.query<TypeState>(
    `SELECT t.id, t.event_id, e.org_id, t.price_cents, t.fee_cents, e.tax_rate_bps, t.seated,
            (t.quantity - t.sold_count - t.held_count)::int AS free_units,
            (e.status = 'published' AND e.starts_at > clock_timestamp()) AS open
       FROM ticket_types t JOIN events e ON e.id = t.event_id
      WHERE t.id = ANY($1::uuid[])
        AND EXISTS (SELECT 1 FROM waitlist_entries w WHERE w.ticket_type_id = t.id)
      ORDER BY t.id`,
    [[...new Set(ticketTypeIds)]],
  );
  for (const t of types) {
    if (!t.open) continue;
    for (let n = 0; n < t.free_units; n++) {
      if (!(await promoteOne(tx, t))) break;
    }
  }
}

/**
 * Pop the first entry. A concurrent leave can delete the entry this statement
 * picked (0 rows); then try the next one while entries remain, so the unit
 * isn't left on public sale while someone waits (R123, security review).
 */
async function popFirst(
  tx: Tx,
  ttId: string,
): Promise<{ user_id: string; email: string; name: string } | undefined> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const { rows } = await tx.query<{ user_id: string; email: string; name: string }>(
      `WITH first AS (
         DELETE FROM waitlist_entries
          WHERE (ticket_type_id, user_id) = (
            SELECT ticket_type_id, user_id FROM waitlist_entries
             WHERE ticket_type_id = $1 ORDER BY seq LIMIT 1)
         RETURNING user_id
       )
       SELECT u.id AS user_id, u.email, u.name FROM first JOIN users u ON u.id = first.user_id`,
      [ttId],
    );
    if (rows[0]) return rows[0];
    const { rows: left } = await tx.query(
      "SELECT 1 FROM waitlist_entries WHERE ticket_type_id = $1 LIMIT 1",
      [ttId],
    );
    if (left.length === 0) return undefined;
  }
  return undefined;
}

/** Pop the first entry and give them one unit. False when the list is empty. */
async function promoteOne(tx: Tx, t: TypeState): Promise<boolean> {
  // R228 (D35): on a seated type, the first free seat (in seat order) goes
  // with the unit; no free seat means nothing to promote.
  let seat: { id: string; label: string } | undefined;
  if (t.seated) {
    const { rows: s } = await tx.query<{ id: string; label: string }>(
      `SELECT id, label FROM seats WHERE ticket_type_id = $1 AND order_id IS NULL
        ORDER BY position LIMIT 1 FOR UPDATE`,
      [t.id],
    );
    seat = s[0];
    if (!seat) return false;
  }
  const who = await popFirst(tx, t.id);
  if (!who) return false;

  // D34: priced at promotion time, never with a promo code (R202).
  const unit = priceUnit(t.price_cents, t.fee_cents, t.tax_rate_bps);
  const total = unitTotal(unit);
  const free = total === 0;
  const { rows } = await tx.query<OrderRow>(
    `INSERT INTO orders AS o (user_id, event_id, org_id, status, total_cents, expires_at, paid_at)
     VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $4 = 'paid' THEN NULL ELSE clock_timestamp() + make_interval(secs => $6) END,
             CASE WHEN $4 = 'paid' THEN now() END)
     RETURNING ${ORDER_COLUMNS}`,
    [who.user_id, t.event_id, t.org_id, free ? "paid" : "pending", total, holdSeconds],
  );
  const order = rows[0]!;
  if (seat) await tx.query("UPDATE seats SET order_id = $1 WHERE id = $2", [order.id, seat.id]);
  await tx.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, seats, unit_price_cents,
                              unit_discount_cents, unit_fee_cents, unit_tax_cents)
     VALUES ($1, $2, 1, $7, $3, $4, $5, $6)`,
    [
      order.id,
      t.id,
      unit.unit_price_cents,
      unit.unit_discount_cents,
      unit.unit_fee_cents,
      unit.unit_tax_cents,
      seat ? [seat.label] : null,
    ],
  );
  // Same counter rules as order creation (R82): a hold, or sold if free.
  await tx.query(
    `UPDATE ticket_types SET ${free ? "sold_count = sold_count + 1" : "held_count = held_count + 1"}
      WHERE id = $1`,
    [t.id],
  );
  if (free) {
    await issueTickets(tx, order.id, who);
    await emitOrderEvent(tx, "order.paid", order); // SPEC §4: free promotions fire order.paid
  }
  const items = await itemsByOrder(tx, [order.id]);
  await emitWebhookEvent(tx, {
    orgId: t.org_id,
    eventId: t.event_id,
    type: "waitlist.promoted",
    data: {
      order: orderView(order, items.get(order.id) ?? []),
      ticket_type_id: t.id,
      user_id: who.user_id,
    },
  });
  return true;
}
