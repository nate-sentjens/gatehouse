import type { Queryable, Tx } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { canSeeEventId, memberScope } from "./access.js";
import { orderTotals, type UnitPrice } from "./pricing.js";
import { isoMillis } from "./time.js";
import { assignSeatsToTickets } from "./seats.js";
import { generateTicketCode } from "./tokens.js";

export type OrderStatus =
  "pending" | "paid" | "cancelled" | "expired" | "partially_refunded" | "refunded";

export interface OrderRow {
  id: string;
  user_id: string;
  event_id: string;
  org_id: string;
  status: OrderStatus;
  total_cents: number;
  expires_at: Date | null;
  card_last4: string | null;
  /** delta-2 (R196): upper case, or null. */
  promo_code: string | null;
  created_at: Date;
}

export const ORDER_COLUMNS =
  "o.id, o.user_id, o.event_id, o.org_id, o.status, o.total_cents, o.expires_at, o.card_last4, " +
  "o.promo_code, o.created_at";

export interface OrderItemRow extends UnitPrice {
  order_id: string;
  ticket_type_id: string;
  quantity: number;
  seats: string[] | null;
}

const ITEM_COLUMNS =
  "order_id, ticket_type_id, quantity, seats, unit_price_cents, unit_discount_cents, unit_fee_cents, unit_tax_cents";

export interface TicketRow {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string | null;
  code: string;
  status: "valid" | "void" | "checked_in";
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
  refunded_cents: number | null;
  transfer_count: number;
  seat: string | null;
  checked_in_at: Date | null;
  created_at: Date;
}

export const TICKET_COLUMNS =
  "k.id, k.order_id, k.ticket_type_id, k.event_id, k.holder_email, k.holder_name, k.code, " +
  "k.status, k.price_paid_cents, k.fee_cents, k.tax_cents, k.refunded_cents, k.transfer_count, k.seat, " +
  "k.checked_in_at, k.created_at";

/**
 * R94, R95 (D8): a pending order past `expires_at` is expired, even before the
 * sweeper has written it. Reads show it that way without writing.
 */
export function effectiveStatus(
  row: Pick<OrderRow, "status" | "expires_at">,
  now = new Date(),
): OrderStatus {
  if (row.status === "pending" && row.expires_at !== null && row.expires_at <= now)
    return "expired";
  return row.status;
}

/** `order` shape (SPEC §2.6); delta-2 adds the price breakdown (R207). */
export function orderView(row: OrderRow, items: OrderItemRow[]) {
  const totals = orderTotals(items);
  return {
    id: row.id,
    user_id: row.user_id,
    event_id: row.event_id,
    items: items.map((i) => ({
      ticket_type_id: i.ticket_type_id,
      quantity: i.quantity,
      seats: i.seats ?? null,
      unit_price_cents: i.unit_price_cents,
      unit_discount_cents: i.unit_discount_cents,
      unit_fee_cents: i.unit_fee_cents,
      unit_tax_cents: i.unit_tax_cents,
    })),
    promo_code: row.promo_code,
    subtotal_cents: totals.subtotal_cents,
    discount_cents: totals.discount_cents,
    fees_cents: totals.fees_cents,
    tax_cents: totals.tax_cents,
    // Stored at creation (R93 payment entry); equals totals.total_cents.
    total_cents: row.total_cents,
    status: effectiveStatus(row),
    expires_at: isoMillis(row.expires_at),
    card_last4: row.card_last4,
    created_at: isoMillis(row.created_at),
  };
}

/**
 * `ticket` shape (SPEC §2.6). `code` is left out (key absent) where the
 * caller may not see it (R241, SPEC §4 "Who sees `code`"). `seat` is null
 * until seated ticket types exist (F22).
 */
export function ticketView(row: TicketRow, opts: { code: boolean } = { code: true }) {
  return {
    id: row.id,
    order_id: row.order_id,
    ticket_type_id: row.ticket_type_id,
    event_id: row.event_id,
    holder_email: row.holder_email,
    holder_name: row.holder_name,
    // Red team: only an explicit `code: false` hides the code, so a call
    // through Array.map (index as opts) can't drop it.
    ...(opts?.code === false ? {} : { code: row.code }),
    seat: row.seat,
    status: row.status,
    price_paid_cents: row.price_paid_cents,
    fee_cents: row.fee_cents,
    tax_cents: row.tax_cents,
    refunded_cents: row.refunded_cents,
    transfer_count: row.transfer_count,
    checked_in_at: isoMillis(row.checked_in_at),
    created_at: isoMillis(row.created_at),
  };
}

/** Items of several orders, grouped by order id (one query for a page). */
export async function itemsByOrder(
  db: Queryable,
  orderIds: string[],
): Promise<Map<string, OrderItemRow[]>> {
  const map = new Map<string, OrderItemRow[]>();
  if (orderIds.length === 0) return map;
  const { rows } = await db.query<OrderItemRow>(
    `SELECT ${ITEM_COLUMNS} FROM order_items
      WHERE order_id = ANY($1::uuid[]) ORDER BY ticket_type_id`,
    [orderIds],
  );
  for (const r of rows) {
    const list = map.get(r.order_id) ?? [];
    list.push(r);
    map.set(r.order_id, list);
  }
  return map;
}

/** Orders as list items: `order` objects in the given row order. */
export async function orderViews(db: Queryable, rows: OrderRow[]) {
  const items = await itemsByOrder(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => orderView(r, items.get(r.id) ?? []));
}

/**
 * `{order, tickets}` for one order. With `holderEmail` (a buyer who isn't
 * org staff for the event), codes of tickets someone else now holds are left
 * out (R241); their `holder_email` is still shown.
 */
export async function orderWithTickets(db: Queryable, order: OrderRow, holderEmail?: string) {
  const items = await itemsByOrder(db, [order.id]);
  const { rows: tickets } = await db.query<TicketRow>(
    `SELECT ${TICKET_COLUMNS} FROM tickets k WHERE k.order_id = $1 ORDER BY k.seq`,
    [order.id],
  );
  const mayShow = (t: TicketRow) =>
    holderEmail === undefined || t.holder_email.toLowerCase() === holderEmail.toLowerCase();
  return {
    order: orderView(order, items.get(order.id) ?? []),
    tickets: tickets.map((t) => ticketView(t, { code: mayShow(t) })),
  };
}

/**
 * R99, R241: `order` objects, each with its `tickets` (one batched ticket
 * query for the page). Codes of tickets someone other than `holderEmail` now
 * holds are left out; no staff check here (D40: staff use the org routes).
 */
export async function orderViewsWithTickets(db: Queryable, rows: OrderRow[], holderEmail: string) {
  const ids = rows.map((r) => r.id);
  const items = await itemsByOrder(db, ids);
  const byOrder = new Map<string, TicketRow[]>();
  if (ids.length > 0) {
    const { rows: tickets } = await db.query<TicketRow>(
      `SELECT ${TICKET_COLUMNS} FROM tickets k WHERE k.order_id = ANY($1::uuid[]) ORDER BY k.seq`,
      [ids],
    );
    for (const t of tickets) {
      const list = byOrder.get(t.order_id!) ?? [];
      list.push(t);
      byOrder.set(t.order_id!, list);
    }
  }
  const mine = holderEmail.toLowerCase();
  return rows.map((r) => ({
    ...orderView(r, items.get(r.id) ?? []),
    tickets: (byOrder.get(r.id) ?? []).map((t) =>
      ticketView(t, { code: t.holder_email.toLowerCase() === mine }),
    ),
  }));
}

/** R241: an org owner/staff member who can see this order's event sees every code. */
export async function seesAllCodes(db: Queryable, order: OrderRow, userId: string) {
  const scope = await memberScope(db, order.org_id, userId);
  return scope !== null && scope !== undefined && (await canSeeEventId(db, scope, order.event_id));
}

export type OrderAccess = "buyer" | "org_member";

/**
 * R25, R26, R98: who may see an order. The buyer, or an owner/staff of the
 * event's org who can see the event (R176); everyone else gets 404 (the order's existence never leaks).
 * The caller must have checked the id is a UUID.
 */
export async function orderAccess(
  db: Queryable,
  order: OrderRow,
  userId: string,
): Promise<OrderAccess> {
  if (order.user_id === userId) return "buyer";
  // R176, R178: other org members only for events they can see (D25).
  const scope = await memberScope(db, order.org_id, userId);
  if (scope && (await canSeeEventId(db, scope, order.event_id))) return "org_member";
  throw errors.notFound();
}

export interface OrderLine {
  ticket_type_id: string;
  quantity: number;
  /** delta-2 (R223, R225): lower-cased, sorted seat labels; absent for unseated lines. */
  seats?: string[];
  /** Set by mergeLines when a seat label repeats (R223 → 400). */
  duplicateSeat?: boolean;
}

/**
 * R78, R84: lines for the same ticket type are added together and sorted by
 * id, so line order and splitting never change the order or its fingerprint.
 */
export function mergeLines(
  items: { ticket_type_id: string; quantity?: number; seats?: string[] }[],
): OrderLine[] {
  const totals = new Map<string, { quantity: number; seats?: string[]; mixed: boolean }>();
  for (const i of items) {
    const id = i.ticket_type_id.toLowerCase();
    const cur = totals.get(id) ?? { quantity: 0, mixed: false };
    if (i.seats) {
      // R223, R225 (D35): seats concatenate across lines, matched ignoring case.
      if (cur.quantity > 0 && !cur.seats) cur.mixed = true;
      cur.seats = [...(cur.seats ?? []), ...i.seats.map((s) => s.toLowerCase())];
      cur.quantity += i.seats.length;
    } else {
      if (cur.seats) cur.mixed = true;
      cur.quantity += i.quantity ?? 0;
    }
    totals.set(id, cur);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ticket_type_id, t]) => {
      const line: OrderLine = { ticket_type_id, quantity: t.quantity };
      if (t.seats) {
        line.seats = [...t.seats].sort();
        if (new Set(t.seats).size !== t.seats.length || t.mixed) line.duplicateSeat = true;
      } else if (t.mixed) line.duplicateSeat = true;
      return line;
    });
}

/** R93, R102, R103: one ticket per unit, holder = buyer, random code, price snapshot. */
export async function issueTickets(
  tx: Tx,
  orderId: string,
  me: { email: string; name: string },
): Promise<void> {
  const { rows: items } = await tx.query<UnitPrice & { ticket_type_id: string; quantity: number }>(
    `SELECT i.ticket_type_id, i.quantity, i.unit_price_cents, i.unit_discount_cents,
            i.unit_fee_cents, i.unit_tax_cents
       FROM order_items i WHERE i.order_id = $1 ORDER BY i.ticket_type_id`,
    [orderId],
  );
  const ttIds: string[] = [];
  const paid: number[] = [];
  const fees: number[] = [];
  const taxes: number[] = [];
  const codes: string[] = [];
  for (const it of items) {
    for (let n = 0; n < it.quantity; n++) {
      ttIds.push(it.ticket_type_id);
      // R205: tickets copy their line's snapshot.
      paid.push(it.unit_price_cents - it.unit_discount_cents);
      fees.push(it.unit_fee_cents);
      taxes.push(it.unit_tax_cents);
      codes.push(generateTicketCode());
    }
  }
  await tx.query(
    `INSERT INTO tickets (event_id, ticket_type_id, order_id, holder_email, holder_name, code,
                          price_paid_cents, fee_cents, tax_cents)
     SELECT o.event_id, x.tt, o.id, $2, $3, x.code, x.paid, x.fee, x.tax
       FROM orders o,
            unnest($4::uuid[], $5::text[], $6::int[], $7::int[], $8::int[])
              WITH ORDINALITY AS x(tt, code, paid, fee, tax, n)
      WHERE o.id = $1
      ORDER BY x.n`,
    [orderId, me.email, me.name, ttIds, codes, paid, fees, taxes],
  );
  await assignSeatsToTickets(tx, orderId); // R226
}
