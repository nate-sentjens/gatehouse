import type { Tx } from "../db/pool.js";

/**
 * F22 seats (delta-2: R217–R230, D35). A seat is taken while `order_id` is
 * set; these release it at every point a unit goes back to stock: expiry
 * (sweeper and lazy), unpaid order cancel, refund, event cancel. Callers hold
 * the ticket-type locks, so a release and a new hold of the same seat are
 * serialised.
 */
export async function releaseSeatsOfOrders(tx: Tx, orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  await tx.query(
    "UPDATE seats SET order_id = NULL, ticket_id = NULL WHERE order_id = ANY($1::uuid[])",
    [orderIds],
  );
}

export async function releaseSeatsOfTickets(tx: Tx, ticketIds: string[]): Promise<void> {
  if (ticketIds.length === 0) return;
  await tx.query(
    "UPDATE seats SET order_id = NULL, ticket_id = NULL WHERE ticket_id = ANY($1::uuid[])",
    [ticketIds],
  );
}

/**
 * R226: after an order's tickets are issued, give each ticket of a seated
 * type one of the order's seats (in seat order) and mark the seat sold.
 */
export async function assignSeatsToTickets(tx: Tx, orderId: string): Promise<void> {
  await tx.query(
    `WITH s AS (
       SELECT id AS seat_id, label, ticket_type_id,
              row_number() OVER (PARTITION BY ticket_type_id ORDER BY position) AS rn
         FROM seats WHERE order_id = $1
     ),
     t AS (
       SELECT id AS ticket_id, ticket_type_id,
              row_number() OVER (PARTITION BY ticket_type_id ORDER BY seq) AS rn
         FROM tickets WHERE order_id = $1 AND seat IS NULL
     ),
     pairs AS (SELECT s.seat_id, s.label, t.ticket_id FROM s JOIN t USING (ticket_type_id, rn)),
     labelled AS (
       UPDATE tickets k SET seat = p.label FROM pairs p WHERE k.id = p.ticket_id RETURNING k.id
     )
     UPDATE seats x SET ticket_id = p.ticket_id FROM pairs p WHERE x.id = p.seat_id`,
    [orderId],
  );
}

/** Seat map status (R222), with expired pending holds read as available (D35). */
export const SEAT_STATUS_SQL = `CASE
  WHEN s.ticket_id IS NOT NULL THEN 'sold'
  WHEN s.order_id IS NULL THEN 'available'
  WHEN o.status IN ('paid', 'partially_refunded') THEN 'sold'
  WHEN o.status = 'pending' AND o.expires_at > now() THEN 'held'
  ELSE 'available' END`;
