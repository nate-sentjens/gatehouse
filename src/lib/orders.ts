import type { Queryable } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { canSeeEventId, memberScope } from "./access.js";
import { isoMillis } from "./time.js";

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
  created_at: Date;
}

export const ORDER_COLUMNS =
  "o.id, o.user_id, o.event_id, o.org_id, o.status, o.total_cents, o.expires_at, o.card_last4, o.created_at";

export interface OrderItemRow {
  order_id: string;
  ticket_type_id: string;
  quantity: number;
  unit_price_cents: number;
}

export interface TicketRow {
  id: string;
  order_id: string | null;
  ticket_type_id: string;
  event_id: string;
  holder_email: string;
  holder_name: string;
  code: string;
  status: "valid" | "void" | "checked_in";
  checked_in_at: Date | null;
  created_at: Date;
}

export const TICKET_COLUMNS =
  "k.id, k.order_id, k.ticket_type_id, k.event_id, k.holder_email, k.holder_name, k.code, " +
  "k.status, k.checked_in_at, k.created_at";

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

/** `order` shape (SPEC §2.6). */
export function orderView(row: OrderRow, items: OrderItemRow[]) {
  return {
    id: row.id,
    user_id: row.user_id,
    event_id: row.event_id,
    items: items.map((i) => ({
      ticket_type_id: i.ticket_type_id,
      quantity: i.quantity,
      unit_price_cents: i.unit_price_cents,
    })),
    total_cents: row.total_cents,
    status: effectiveStatus(row),
    expires_at: isoMillis(row.expires_at),
    card_last4: row.card_last4,
    created_at: isoMillis(row.created_at),
  };
}

/** `ticket` shape (SPEC §2.6). */
export function ticketView(row: TicketRow) {
  return {
    id: row.id,
    order_id: row.order_id,
    ticket_type_id: row.ticket_type_id,
    event_id: row.event_id,
    holder_email: row.holder_email,
    holder_name: row.holder_name,
    code: row.code,
    status: row.status,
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
    `SELECT order_id, ticket_type_id, quantity, unit_price_cents FROM order_items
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

/** `{order, tickets}` for one order. */
export async function orderWithTickets(db: Queryable, order: OrderRow) {
  const items = await itemsByOrder(db, [order.id]);
  const { rows: tickets } = await db.query<TicketRow>(
    `SELECT ${TICKET_COLUMNS} FROM tickets k WHERE k.order_id = $1 ORDER BY k.seq`,
    [order.id],
  );
  return { order: orderView(order, items.get(order.id) ?? []), tickets: tickets.map(ticketView) };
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
}

/**
 * R78, R84: lines for the same ticket type are added together and sorted by
 * id, so line order and splitting never change the order or its fingerprint.
 */
export function mergeLines(items: OrderLine[]): OrderLine[] {
  const totals = new Map<string, number>();
  for (const i of items) {
    const id = i.ticket_type_id.toLowerCase();
    totals.set(id, (totals.get(id) ?? 0) + i.quantity);
  }
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([ticket_type_id, quantity]) => ({ ticket_type_id, quantity }));
}
