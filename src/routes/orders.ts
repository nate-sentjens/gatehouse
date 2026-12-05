import type { FastifyInstance } from "fastify";
import { releaseSeatsOfOrders } from "../lib/seats.js";
import { type Queryable, type Tx, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import {
  claimKey,
  completedResponse,
  isIdempotencyKey,
  parseIdempotencyKey,
  saveResponse,
  type StoredResponse,
} from "../lib/idempotency.js";
import {
  clockAfterLock,
  lockAndReleaseExpiredHolds,
  lockOrderTicketTypes,
  salesOpen,
} from "../lib/inventory.js";
import {
  mergeLines,
  type OrderLine,
  ORDER_COLUMNS,
  orderAccess,
  type OrderRow,
  orderViews,
  orderWithTickets,
  seesAllCodes,
  orderViewsWithTickets,
  TICKET_COLUMNS,
  type TicketRow,
  ticketView,
  issueTickets,
} from "../lib/orders.js";
import { eventScope, visibleEventParams, visibleEventSql } from "../lib/access.js";
import { isUuid } from "../lib/orgs.js";
import { priceUnit, type UnitPrice, unitTotal } from "../lib/pricing.js";
import { emitOrderEvent } from "../lib/webhooks.js";
import { createOrderBody, payBody } from "../schemas/index.js";
import { promoteWaitlist } from "../lib/waitlist.js";
import {
  appliesTo,
  findUsablePromo,
  recordRedemption,
  releaseRedemptions,
  redeem,
  unitDiscount,
} from "../lib/promo.js";

/** R89, R90: the mock card processor. */
export const CARD_OK = "4242424242424242";
export const CARD_DECLINED = "4000000000000002";
/** D24: total units in one order (the largest max_per_order, R65). */
export const MAX_UNITS_PER_ORDER = 1000;

/** F6: R74–R87, R98–R103; F7: R88–R96 (pay, cancel, expiry). */
export async function orderRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  // R74–R87
  app.post<{ Params: { eventId: string } }>("/events/:eventId/orders", async (req, reply) => {
    const me = caller(req);
    const { eventId } = req.params;

    // R84 (SPEC §4 "Which responses are stored for replay"): a retry with a
    // known key and the same body replays the stored response verbatim, even
    // if the event or ticket types have changed since. Only well-formed
    // requests can match, so the static 400s come first; for keys not seen
    // before, the order is 404 → 400 → 409.
    const header = req.headers["idempotency-key"];
    const parsed = createOrderBody.safeParse(req.body);
    if (isIdempotencyKey(header) && parsed.success && isUuid(eventId)) {
      const fp = orderFingerprint(
        eventId,
        mergeLines(parsed.data.items),
        parsed.data.promo_code ?? undefined,
      );
      const replay = await completedResponse(pool, me.userId, "order_create", header, fp);
      if (replay) return reply.status(replay.status).send(replay.body);
    }

    // 404 (R75): only published events take orders.
    const event = await publishedEvent(pool, eventId, false);

    // 400 (R83, R74, R77, R78)
    const key = parseIdempotencyKey(header);
    const body = parseBody(createOrderBody, req.body);
    const lines = mergeLines(body.items);
    const ids = lines.map((l) => l.ticket_type_id);
    const { rows: known } = await pool.query<{
      id: string;
      max_per_order: number;
      seated: boolean;
    }>(
      "SELECT id, max_per_order, seated FROM ticket_types WHERE event_id = $1 AND id = ANY($2::uuid[])",
      [event.id, ids],
    );
    const maxPer = new Map(known.map((t) => [t.id, t.max_per_order]));
    const seated = new Map(known.map((t) => [t.id, t.seated]));
    for (const l of lines) {
      const max = maxPer.get(l.ticket_type_id);
      if (max === undefined) {
        throw errors.validation("Ticket type is not part of this event", [
          { path: "items.ticket_type_id", message: "not a ticket type of this event" },
        ]);
      }
      checkSeatedLine(l, seated.get(l.ticket_type_id)!);
      if (l.quantity > max) {
        throw errors.badRequest(
          "max_per_order_exceeded",
          `At most ${max} tickets of this type per order`,
        );
      }
    }
    // D24: one order holds at most MAX_UNITS_PER_ORDER units in total (spec
    // is silent; caps ticket rows and the stored replay per request).
    if (lines.reduce((n, l) => n + l.quantity, 0) > MAX_UNITS_PER_ORDER) {
      throw errors.validation(`An order can hold at most ${MAX_UNITS_PER_ORDER} tickets`, [
        { path: "items", message: `total quantity over ${MAX_UNITS_PER_ORDER}` },
      ]);
    }
    // Red team (low): seat labels are looked up only after the count limits pass.
    for (const l of lines) await checkSeatLabels(pool, l);
    // R196 (D33): invalid_promo_code is a 400, so it comes before the key's
    // 409s; it is checked again under the code's lock inside the transaction.
    const promoCode = body.promo_code ?? undefined;
    if (promoCode !== undefined) {
      await findUsablePromo(pool, event.id, promoCode, ids);
    }
    // R201: the code is part of the body for idempotency (case-insensitive).
    const fingerprint = orderFingerprint(event.id, lines, promoCode);

    const result = await withTx(pool, async (tx): Promise<StoredResponse> => {
      const prior = await claimKey(tx, me.userId, "order_create", key, fingerprint);
      if (prior) return prior;
      const created = await createOrder(tx, me, eventId, lines, config.orderHoldSeconds, promoCode);
      const response: StoredResponse = { status: 201, body: created };
      await saveResponse(tx, me.userId, "order_create", key, response);
      return response;
    });
    return reply.status(result.status).send(result.body);
  });

  // R88–R93, R95, R26
  app.post<{ Params: { orderId: string } }>("/orders/:orderId/pay", async (req) => {
    const me = caller(req);
    const order = await loadOrder(pool, req.params.orderId);
    if ((await orderAccess(pool, order, me.userId)) !== "buyer") {
      throw errors.forbidden("Only the buyer can pay for this order");
    }
    const body = parseBody(payBody, req.body);
    const card = body.card_number;
    if (typeof card !== "string" || (card !== CARD_OK && card !== CARD_DECLINED)) {
      throw errors.badRequest("invalid_card", "Card number is not valid");
    }
    return withTx(pool, async (tx) => {
      // F12 (D38, security review): take the event FOR SHARE before the order,
      // like order create. A pay can't commit while the cancel cascade holds
      // the event, so it pays before the cascade (and is refunded by it) or
      // after, and sees `cancelled`.
      const { rows: ev } = await tx.query<{ status: string }>(
        "SELECT status FROM events WHERE id = $1 FOR SHARE",
        [order.event_id],
      );
      const locked = await lockPendingOrder(tx, order.id);
      await lockOrderTicketTypes(tx, locked.id);
      if (ev[0]?.status === "cancelled") {
        throw errors.conflict("invalid_order_state", "This order is not pending");
      }
      // R89 (D2): 402 only after every 400 and 409 check; the order stays pending.
      if (card === CARD_DECLINED) throw errors.paymentDeclined();
      const { rows } = await tx.query<OrderRow>(
        `UPDATE orders o SET status = 'paid', card_last4 = $2, paid_at = now()
          WHERE o.id = $1 RETURNING ${ORDER_COLUMNS}`,
        [locked.id, card.slice(-4)],
      );
      const paid = rows[0]!;
      await settleHeldAsSold(tx, paid.id);
      await issueTickets(tx, paid.id, me);
      // R93: one payment entry per order (unique index backs this up).
      await tx.query(
        `INSERT INTO ledger_entries (org_id, order_id, type, amount_cents)
         VALUES ($1, $2, 'payment', $3)`,
        [paid.org_id, paid.id, paid.total_cents],
      );
      await emitOrderEvent(tx, "order.paid", paid); // R144, R150: same transaction
      return orderWithTickets(tx, paid);
    });
  });

  // R96, R95, R26
  app.post<{ Params: { orderId: string } }>("/orders/:orderId/cancel", async (req) => {
    const me = caller(req);
    const order = await loadOrder(pool, req.params.orderId);
    if ((await orderAccess(pool, order, me.userId)) !== "buyer") {
      throw errors.forbidden("Only the buyer can cancel this order");
    }
    return withTx(pool, async (tx) => {
      const locked = await lockPendingOrder(tx, order.id);
      const { rows } = await tx.query<OrderRow>(
        `UPDATE orders o SET status = 'cancelled' WHERE o.id = $1 RETURNING ${ORDER_COLUMNS}`,
        [locked.id],
      );
      // Release the hold immediately (R96), to the waitlist first (R97, R120).
      await lockOrderTicketTypes(tx, locked.id);
      await tx.query(
        `UPDATE ticket_types t SET held_count = t.held_count - i.quantity
           FROM order_items i WHERE i.order_id = $1 AND t.id = i.ticket_type_id`,
        [locked.id],
      );
      await releaseRedemptions(tx, [locked.id]); // R199: cancelled unpaid
      await releaseSeatsOfOrders(tx, [locked.id]); // R222
      await promoteWaitlist(tx, await orderTicketTypeIds(tx, locked.id));
      const { order: view } = await orderWithTickets(tx, rows[0]!);
      return { order: view };
    });
  });

  // R98, R25
  app.get<{ Params: { orderId: string } }>("/orders/:orderId", async (req) => {
    const me = caller(req);
    const order = await loadOrder(pool, req.params.orderId);
    const access = await orderAccess(pool, order, me.userId);
    const all = access === "org_member" || (await seesAllCodes(pool, order, me.userId));
    return orderWithTickets(pool, order, all ? undefined : me.email);
  });

  // R99
  app.get("/me/orders", async (req) => {
    const me = caller(req);
    const scope = `me-orders:${me.userId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<OrderRow & { seq: number }>(
      `SELECT ${ORDER_COLUMNS}, o.seq FROM orders o
        WHERE o.user_id = $1 AND o.seq > $2 ORDER BY o.seq LIMIT $3`,
      [me.userId, page.afterSeq, page.limit + 1],
    );
    // R99, R241: each order with its tickets; codes only for tickets the buyer still holds.
    const shaped = toPage(rows, page, scope, config.cursorSecret, (r) => r);
    return {
      items: await orderViewsWithTickets(pool, shaped.items, me.email),
      next_cursor: shaped.next_cursor,
    };
  });

  // R100, R103: tickets held under the caller's email, compared case-insensitively.
  app.get("/me/tickets", async (req) => {
    const me = caller(req);
    const scope = `me-tickets:${me.userId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<TicketRow & { seq: number }>(
      `SELECT ${TICKET_COLUMNS}, k.seq FROM tickets k
        WHERE lower(k.holder_email) = lower($1) AND k.seq > $2 ORDER BY k.seq LIMIT $3`,
      [me.email, page.afterSeq, page.limit + 1],
    );
    // R100: the caller holds these tickets, so they see the codes.
    return toPage(rows, page, scope, config.cursorSecret, (t) => ticketView(t));
  });

  // R101, R18, R177: only orders of events the caller can see.
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/orders", async (req) => {
    const me = caller(req);
    const { orgId } = req.params;
    const access = await eventScope(pool, orgId, me.userId);
    const scope = `org-orders:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<OrderRow & { seq: number }>(
      `SELECT ${ORDER_COLUMNS}, o.seq FROM orders o JOIN events e ON e.id = o.event_id
        WHERE o.org_id = $1 AND o.seq > $2 AND ${visibleEventSql("e.team_id", 4)}
        ORDER BY o.seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1, ...visibleEventParams(access)],
    );
    return pageOfOrders(pool, rows, page, scope, config.cursorSecret);
  });
}

/** R84, R85: what makes two order requests "the same": path plus merged, sorted lines. */
function orderFingerprint(eventId: string, lines: OrderLine[], promoCode?: string): string {
  return JSON.stringify({
    path: `/api/events/${eventId.toLowerCase()}/orders`,
    lines,
    promo_code: promoCode?.toUpperCase() ?? null,
  });
}

interface Caller {
  userId: string;
  email: string;
  name: string;
}

interface PublishedEvent {
  id: string;
  org_id: string;
  starts_at: Date;
  tax_rate_bps: number;
}

/** R75: a published event, else 404. `share` locks it against a concurrent cancel. */
async function publishedEvent(
  db: Queryable,
  eventId: string,
  share: boolean,
): Promise<PublishedEvent> {
  if (!isUuid(eventId)) throw errors.notFound();
  const { rows } = await db.query<PublishedEvent>(
    `SELECT id, org_id, starts_at, tax_rate_bps FROM events WHERE id = $1 AND status = 'published'${
      share ? " FOR SHARE" : ""
    }`,
    [eventId],
  );
  const event = rows[0];
  if (!event) throw errors.notFound();
  return event;
}

/**
 * R76, R79–R82: lock the ticket types (in id order, so concurrent orders
 * can't deadlock), release expired holds (P1), check the sales window
 * (409 sales_closed), then availability for every line (409 sold_out) before
 * writing anything. Free orders are paid at once with tickets and no ledger
 * entry (R81).
 */
async function createOrder(
  tx: Tx,
  me: Caller,
  eventId: string,
  lines: OrderLine[],
  holdSeconds: number,
  promoCode?: string,
) {
  const event = await publishedEvent(tx, eventId, true);
  const ids = lines.map((l) => l.ticket_type_id);
  await lockAndReleaseExpiredHolds(tx, ids);
  const { rows: tts } = await tx.query<{
    id: string;
    price_cents: number;
    fee_cents: number;
    quantity: number;
    sold_count: number;
    held_count: number;
    sales_start: Date | null;
    sales_end: Date | null;
    now: Date;
  }>(
    `SELECT id, price_cents, fee_cents, quantity, sold_count, held_count, sales_start, sales_end, clock_timestamp() AS now
       FROM ticket_types WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const byId = new Map(tts.map((t) => [t.id, t]));
  for (const l of lines) {
    const t = byId.get(l.ticket_type_id)!;
    if (!salesOpen(t.now, t.sales_start, t.sales_end, event.starts_at)) {
      throw errors.conflict("sales_closed", "Sales are closed for this ticket type");
    }
  }
  // R197–R200 (D33): already_used → exhausted, after sales_closed and
  // before sold_out; under the code's lock, taken after the ticket types'.
  const promo =
    promoCode === undefined ? null : await redeem(tx, event.id, promoCode, ids, me.userId);
  // R224, R227 (D35): seats after promo and before sold_out, locked in id
  // order under the ticket-type locks; expired holds were released above.
  for (const l of lines) {
    if (!l.seats) continue;
    const { rows: free } = await tx.query<{ id: string }>(
      `SELECT id FROM seats WHERE ticket_type_id = $1 AND lower(label) = ANY($2::text[])
          AND order_id IS NULL ORDER BY id FOR UPDATE`,
      [l.ticket_type_id, l.seats],
    );
    if (free.length !== l.seats.length) {
      throw errors.conflict("seat_unavailable", "A requested seat is not available");
    }
  }
  for (const l of lines) {
    const t = byId.get(l.ticket_type_id)!;
    if (t.quantity - t.sold_count - t.held_count < l.quantity) {
      throw errors.conflict("sold_out", "Not enough tickets left");
    }
  }

  // R205, R209 (D34): price each line now, under the ticket-type locks; the
  // snapshot never changes. R208: free only when the total is 0.
  const units: UnitPrice[] = lines.map((l) => {
    const t = byId.get(l.ticket_type_id)!;
    // R206: only eligible ticket types are discounted; fees never are.
    const discount =
      promo && appliesTo(promo, l.ticket_type_id) ? unitDiscount(promo, t.price_cents) : 0;
    return priceUnit(t.price_cents, t.fee_cents, event.tax_rate_bps, discount);
  });
  const total = lines.reduce((sum, l, i) => sum + l.quantity * unitTotal(units[i]!), 0);
  const free = total === 0;
  const { rows: orders } = await tx.query<OrderRow>(
    `INSERT INTO orders AS o (user_id, event_id, org_id, status, total_cents, expires_at, paid_at,
                              promo_code)
     VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $4 = 'paid' THEN NULL ELSE clock_timestamp() + make_interval(secs => $6) END,
             $7, $8)
     RETURNING ${ORDER_COLUMNS}`,
    [
      me.userId,
      event.id,
      event.org_id,
      free ? "paid" : "pending",
      total,
      holdSeconds,
      free ? new Date() : null,
      promo?.code ?? null,
    ],
  );
  const order = orders[0]!;
  await tx.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents,
                              unit_discount_cents, unit_fee_cents, unit_tax_cents)
     SELECT $1, x.* FROM unnest($2::uuid[], $3::int[], $4::int[], $5::int[], $6::int[], $7::int[]) AS x`,
    [
      order.id,
      ids,
      lines.map((l) => l.quantity),
      units.map((u) => u.unit_price_cents),
      units.map((u) => u.unit_discount_cents),
      units.map((u) => u.unit_fee_cents),
      units.map((u) => u.unit_tax_cents),
    ],
  );
  // R224, R227: one conditional UPDATE per seated line; a short row count
  // means a seat was taken, and the whole order rolls back.
  for (const l of lines) {
    if (!l.seats) continue;
    const { rows: held } = await tx.query<{ label: string; position: number }>(
      `UPDATE seats SET order_id = $1
        WHERE ticket_type_id = $2 AND lower(label) = ANY($3::text[]) AND order_id IS NULL
        RETURNING label, position`,
      [order.id, l.ticket_type_id, l.seats],
    );
    if (held.length !== l.seats.length) {
      throw errors.conflict("seat_unavailable", "A requested seat is not available");
    }
    // R218: the order shows the labels as created, in seat order.
    await tx.query(
      "UPDATE order_items SET seats = $3 WHERE order_id = $1 AND ticket_type_id = $2",
      [
        order.id,
        l.ticket_type_id,
        held.sort((a, b) => a.position - b.position).map((h) => h.label),
      ],
    );
  }
  if (promo) await recordRedemption(tx, promo.id, me.userId, order.id); // R199
  // Guarded counter update; the table's check constraint is the backstop (R82).
  const column = free ? "sold_count" : "held_count";
  await tx.query(
    `UPDATE ticket_types t SET ${column} = t.${column} + x.q
       FROM unnest($1::uuid[], $2::int[]) AS x(id, q) WHERE t.id = x.id`,
    [ids, lines.map((l) => l.quantity)],
  );
  if (free) {
    await issueTickets(tx, order.id, me);
    await emitOrderEvent(tx, "order.paid", order); // SPEC §4: free orders are paid at creation
  }
  return orderWithTickets(tx, order);
}

async function loadOrder(db: Queryable, orderId: string): Promise<OrderRow> {
  if (!isUuid(orderId)) throw errors.notFound();
  const { rows } = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = $1`,
    [orderId],
  );
  const order = rows[0];
  if (!order) throw errors.notFound();
  return order;
}

/**
 * R91, R95, R96: lock the order; it must be pending and not past expires_at,
 * else 409 invalid_order_state (the sweeper records the expiry).
 */
async function lockPendingOrder(tx: Tx, orderId: string): Promise<OrderRow> {
  const { rows } = await tx.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = $1 FOR UPDATE`,
    [orderId],
  );
  const order = rows[0]!;
  // R95: compare with the clock *after* the lock was granted. now() is the
  // transaction's start time, so a pay that waited for the lock could treat
  // an order that expired meanwhile as live.
  const live = order.expires_at !== null && order.expires_at > (await clockAfterLock(tx));
  if (order.status !== "pending" || !live) {
    throw errors.conflict("invalid_order_state", "This order is not pending");
  }
  return order;
}

/** R93: on payment, the order's held units become sold units. Locks in id order. */
async function settleHeldAsSold(tx: Tx, orderId: string): Promise<void> {
  await lockOrderTicketTypes(tx, orderId);
  await tx.query(
    `UPDATE ticket_types t SET held_count = t.held_count - i.quantity, sold_count = t.sold_count + i.quantity
       FROM order_items i WHERE i.order_id = $1 AND t.id = i.ticket_type_id`,
    [orderId],
  );
}

async function pageOfOrders(
  db: Queryable,
  rows: (OrderRow & { seq: number })[],
  page: { limit: number; afterSeq: number },
  scope: string,
  key: Buffer,
) {
  const shaped = toPage(rows, page, scope, key, (r) => r);
  return { items: await orderViews(db, shaped.items), next_cursor: shaped.next_cursor };
}

/**
 * R223 (D35): `seats` for a seated type, `quantity` for an unseated one; no
 * label repeated across the merged lines; every label a seat of the type.
 */
const badSeats = (message: string) =>
  errors.validation(message, [{ path: "items.seats", message }]);

function checkSeatedLine(l: OrderLine, isSeated: boolean): void {
  if (l.duplicateSeat) throw badSeats("A seat is listed twice, or seats and quantity are mixed");
  if (isSeated && !l.seats) throw badSeats("A seated ticket type takes seats, not quantity");
  if (!isSeated && l.seats) throw badSeats("Only seated ticket types take seats");
}

/** R223: every label is a seat of the type (after max_per_order and the unit cap). */
async function checkSeatLabels(db: Queryable, l: OrderLine): Promise<void> {
  if (!l.seats) return;
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM seats WHERE ticket_type_id = $1 AND lower(label) = ANY($2::text[])",
    [l.ticket_type_id, l.seats],
  );
  if (rows[0]!.n !== l.seats.length) throw badSeats("Unknown seat label");
}

/** Ticket types of one order (its lines). */
async function orderTicketTypeIds(db: Queryable, orderId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    "SELECT ticket_type_id AS id FROM order_items WHERE order_id = $1",
    [orderId],
  );
  return rows.map((r) => r.id);
}
