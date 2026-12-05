import type { FastifyInstance } from "fastify";
import { type Queryable, type Tx, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import { lockAndReleaseExpiredHolds, lockOrderTicketTypes, salesOpen } from "../lib/inventory.js";
import {
  mergeLines,
  ORDER_COLUMNS,
  orderAccess,
  type OrderRow,
  orderViews,
  orderWithTickets,
  TICKET_COLUMNS,
  type TicketRow,
  ticketView,
} from "../lib/orders.js";
import { isUuid, requireMember } from "../lib/orgs.js";
import { generateTicketCode } from "../lib/tokens.js";
import { idempotencyKey } from "../schemas/common.js";
import { createOrderBody, payBody } from "../schemas/index.js";

/** R89, R90: the mock card processor. */
export const CARD_OK = "4242424242424242";
export const CARD_DECLINED = "4000000000000002";

interface StoredResponse {
  status: number;
  body: unknown;
}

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
    const keyResult = idempotencyKey.safeParse(req.headers["idempotency-key"]);
    const parsed = createOrderBody.safeParse(req.body);
    if (keyResult.success && parsed.success && isUuid(eventId)) {
      const replay = await storedResponse(
        pool,
        me.userId,
        keyResult.data,
        orderFingerprint(eventId, mergeLines(parsed.data.items)),
      );
      if (replay) return reply.status(replay.status).send(replay.body);
    }

    // 404 (R75): only published events take orders.
    const event = await publishedEvent(pool, eventId, false);

    // 400 (R83, R74, R77, R78)
    if (!keyResult.success) {
      throw errors.validation(
        "Idempotency-Key header must be 1 to 255 printable ASCII characters",
        [{ path: "Idempotency-Key", message: "required, 1-255 printable ASCII" }],
      );
    }
    const key = keyResult.data;
    const body = parseBody(createOrderBody, req.body);
    const lines = mergeLines(body.items);
    const ids = lines.map((l) => l.ticket_type_id);
    const { rows: known } = await pool.query<{ id: string; max_per_order: number }>(
      "SELECT id, max_per_order FROM ticket_types WHERE event_id = $1 AND id = ANY($2::uuid[])",
      [event.id, ids],
    );
    const maxPer = new Map(known.map((t) => [t.id, t.max_per_order]));
    for (const l of lines) {
      const max = maxPer.get(l.ticket_type_id);
      if (max === undefined) {
        throw errors.validation("Ticket type is not part of this event", [
          { path: "items.ticket_type_id", message: "not a ticket type of this event" },
        ]);
      }
      if (l.quantity > max) {
        throw errors.badRequest(
          "max_per_order_exceeded",
          `At most ${max} tickets of this type per order`,
        );
      }
    }
    const fingerprint = orderFingerprint(event.id, lines);

    const result = await withTx(pool, async (tx): Promise<StoredResponse> => {
      // R84–R87: the key row is written in this transaction. A concurrent
      // duplicate waits on the primary key, then replays; a failed request
      // rolls back and leaves the key unused. Keys older than 48 h are reused.
      const claimed = await tx.query(
        `INSERT INTO idempotency_keys (user_id, operation, key, fingerprint)
         VALUES ($1, 'order_create', $2, $3)
         ON CONFLICT (user_id, operation, key) DO UPDATE
           SET fingerprint = EXCLUDED.fingerprint, response_status = NULL,
               response_body = NULL, created_at = now()
           WHERE idempotency_keys.created_at < now() - interval '48 hours'
         RETURNING 1`,
        [me.userId, key, fingerprint],
      );
      if (claimed.rowCount === 0) {
        const { rows } = await tx.query<{
          fingerprint: string;
          response_status: number;
          response_body: unknown;
        }>(
          `SELECT fingerprint, response_status, response_body FROM idempotency_keys
            WHERE user_id = $1 AND operation = 'order_create' AND key = $2`,
          [me.userId, key],
        );
        const prior = rows[0]!;
        if (prior.fingerprint !== fingerprint) {
          throw errors.conflict(
            "idempotency_conflict",
            "This Idempotency-Key was already used with a different request",
          );
        }
        return { status: prior.response_status, body: prior.response_body };
      }

      const created = await createOrder(tx, me, eventId, lines, config.orderHoldSeconds);
      const response: StoredResponse = { status: 201, body: created };
      await tx.query(
        `UPDATE idempotency_keys SET response_status = $3, response_body = $4
          WHERE user_id = $1 AND operation = 'order_create' AND key = $2`,
        [me.userId, key, response.status, JSON.stringify(response.body)],
      );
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
    if (body.card_number !== CARD_OK && body.card_number !== CARD_DECLINED) {
      throw errors.badRequest("invalid_card", "Card number is not valid");
    }
    return withTx(pool, async (tx) => {
      const locked = await lockPendingOrder(tx, order.id);
      // R89 (D2): 402 only after every 400 and 409 check; the order stays pending.
      if (body.card_number === CARD_DECLINED) throw errors.paymentDeclined();
      const { rows } = await tx.query<OrderRow>(
        `UPDATE orders o SET status = 'paid', card_last4 = $2, paid_at = now()
          WHERE o.id = $1 RETURNING ${ORDER_COLUMNS}`,
        [locked.id, body.card_number.slice(-4)],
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
      // Release the hold immediately (R96). F9 will offer it to the waitlist first (R97).
      await lockOrderTicketTypes(tx, locked.id);
      await tx.query(
        `UPDATE ticket_types t SET held_count = t.held_count - i.quantity
           FROM order_items i WHERE i.order_id = $1 AND t.id = i.ticket_type_id`,
        [locked.id],
      );
      const { order: view } = await orderWithTickets(tx, rows[0]!);
      return { order: view };
    });
  });

  // R98, R25
  app.get<{ Params: { orderId: string } }>("/orders/:orderId", async (req) => {
    const me = caller(req);
    const order = await loadOrder(pool, req.params.orderId);
    await orderAccess(pool, order, me.userId);
    return orderWithTickets(pool, order);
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
    return pageOfOrders(pool, rows, page, scope, config.cursorSecret);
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
    return toPage(rows, page, scope, config.cursorSecret, ticketView);
  });

  // R101, R18
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/orders", async (req) => {
    const me = caller(req);
    const { orgId } = req.params;
    await requireMember(pool, orgId, me.userId);
    const scope = `org-orders:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<OrderRow & { seq: number }>(
      `SELECT ${ORDER_COLUMNS}, o.seq FROM orders o
        WHERE o.org_id = $1 AND o.seq > $2 ORDER BY o.seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    );
    return pageOfOrders(pool, rows, page, scope, config.cursorSecret);
  });
}

/** R84, R85: what makes two order requests "the same": path plus merged, sorted lines. */
function orderFingerprint(
  eventId: string,
  lines: { ticket_type_id: string; quantity: number }[],
): string {
  return JSON.stringify({ path: `/api/events/${eventId.toLowerCase()}/orders`, lines });
}

/** A completed response stored under (user, key) with this exact fingerprint, if any. */
async function storedResponse(
  db: Queryable,
  userId: string,
  key: string,
  fingerprint: string,
): Promise<StoredResponse | null> {
  const { rows } = await db.query<{ response_status: number; response_body: unknown }>(
    `SELECT response_status, response_body FROM idempotency_keys
      WHERE user_id = $1 AND operation = 'order_create' AND key = $2 AND fingerprint = $3
        AND response_status IS NOT NULL AND created_at >= now() - interval '48 hours'`,
    [userId, key, fingerprint],
  );
  const row = rows[0];
  return row ? { status: row.response_status, body: row.response_body } : null;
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
}

/** R75: a published event, else 404. `share` locks it against a concurrent cancel. */
async function publishedEvent(
  db: Queryable,
  eventId: string,
  share: boolean,
): Promise<PublishedEvent> {
  if (!isUuid(eventId)) throw errors.notFound();
  const { rows } = await db.query<PublishedEvent>(
    `SELECT id, org_id, starts_at FROM events WHERE id = $1 AND status = 'published'${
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
  lines: { ticket_type_id: string; quantity: number }[],
  holdSeconds: number,
) {
  const event = await publishedEvent(tx, eventId, true);
  const ids = lines.map((l) => l.ticket_type_id);
  await lockAndReleaseExpiredHolds(tx, ids);
  const { rows: tts } = await tx.query<{
    id: string;
    price_cents: number;
    quantity: number;
    sold_count: number;
    held_count: number;
    sales_start: Date | null;
    sales_end: Date | null;
    now: Date;
  }>(
    `SELECT id, price_cents, quantity, sold_count, held_count, sales_start, sales_end, now() AS now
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
  for (const l of lines) {
    const t = byId.get(l.ticket_type_id)!;
    if (t.quantity - t.sold_count - t.held_count < l.quantity) {
      throw errors.conflict("sold_out", "Not enough tickets left");
    }
  }

  const total = lines.reduce(
    (sum, l) => sum + l.quantity * byId.get(l.ticket_type_id)!.price_cents,
    0,
  );
  const free = total === 0;
  const { rows: orders } = await tx.query<OrderRow>(
    `INSERT INTO orders AS o (user_id, event_id, org_id, status, total_cents, expires_at, paid_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7)
     RETURNING ${ORDER_COLUMNS}`,
    [
      me.userId,
      event.id,
      event.org_id,
      free ? "paid" : "pending",
      total,
      holdSeconds,
      free ? new Date() : null,
    ],
  );
  const order = orders[0]!;
  await tx.query(
    `INSERT INTO order_items (order_id, ticket_type_id, quantity, unit_price_cents)
     SELECT $1, x.id, x.q, t.price_cents
       FROM unnest($2::uuid[], $3::int[]) AS x(id, q) JOIN ticket_types t ON t.id = x.id`,
    [order.id, ids, lines.map((l) => l.quantity)],
  );
  // Guarded counter update; the table's check constraint is the backstop (R82).
  const column = free ? "sold_count" : "held_count";
  await tx.query(
    `UPDATE ticket_types t SET ${column} = t.${column} + x.q
       FROM unnest($1::uuid[], $2::int[]) AS x(id, q) WHERE t.id = x.id`,
    [ids, lines.map((l) => l.quantity)],
  );
  if (free) await issueTickets(tx, order.id, me);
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
  const { rows } = await tx.query<OrderRow & { live: boolean }>(
    `SELECT ${ORDER_COLUMNS}, (o.expires_at > now()) AS live FROM orders o WHERE o.id = $1 FOR UPDATE`,
    [orderId],
  );
  const order = rows[0]!;
  if (order.status !== "pending" || !order.live) {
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

/** R93, R102, R103: one ticket per unit, holder = buyer, random code, price snapshot. */
async function issueTickets(tx: Tx, orderId: string, me: Caller): Promise<void> {
  const { rows: items } = await tx.query<{
    ticket_type_id: string;
    quantity: number;
    unit_price_cents: number;
  }>(
    `SELECT i.ticket_type_id, i.quantity, i.unit_price_cents, o.event_id FROM order_items i
       JOIN orders o ON o.id = i.order_id WHERE i.order_id = $1 ORDER BY i.ticket_type_id`,
    [orderId],
  );
  const ttIds: string[] = [];
  const prices: number[] = [];
  const codes: string[] = [];
  for (const it of items) {
    for (let n = 0; n < it.quantity; n++) {
      ttIds.push(it.ticket_type_id);
      prices.push(it.unit_price_cents);
      codes.push(generateTicketCode());
    }
  }
  await tx.query(
    `INSERT INTO tickets (event_id, ticket_type_id, order_id, holder_email, holder_name, code, price_cents)
     SELECT o.event_id, x.tt, o.id, $2, $3, x.code, x.price
       FROM orders o, unnest($4::uuid[], $5::text[], $6::int[]) WITH ORDINALITY AS x(tt, code, price, n)
      WHERE o.id = $1
      ORDER BY x.n`,
    [orderId, me.email, me.name, ttIds, codes, prices],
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
