import type { Queryable } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { LIVE_HELD_SQL } from "./inventory.js";
import { isUuid } from "./orgs.js";
import { isoMillis, isoSeconds } from "./time.js";

export type EventStatus = "draft" | "published" | "cancelled";

export interface EventRow {
  id: string;
  org_id: string;
  team_id: string | null;
  tax_rate_bps: number;
  title: string;
  description: string;
  timezone: string;
  starts_at_local: string;
  ends_at_local: string;
  starts_at: Date;
  ends_at: Date;
  status: EventStatus;
  cover_updated_at: Date | null;
  created_at: Date;
}

export const EVENT_COLUMNS =
  "e.id, e.org_id, e.team_id, e.tax_rate_bps, e.title, e.description, e.timezone, e.starts_at_local, e.ends_at_local, " +
  "e.starts_at, e.ends_at, e.status, e.cover_updated_at, e.created_at";

/** `event` shape (SPEC §2.6). `cover_url` is the public cover route once a cover exists. */
export function eventView(row: EventRow) {
  return {
    id: row.id,
    org_id: row.org_id,
    team_id: row.team_id,
    tax_rate_bps: row.tax_rate_bps,
    title: row.title,
    description: row.description,
    timezone: row.timezone,
    starts_at_local: row.starts_at_local,
    ends_at_local: row.ends_at_local,
    starts_at: isoSeconds(row.starts_at),
    ends_at: isoSeconds(row.ends_at),
    status: row.status,
    cover_url: row.cover_updated_at ? `/api/events/${row.id}/cover` : null,
    created_at: isoMillis(row.created_at),
  };
}

export interface TicketTypeRow {
  id: string;
  event_id: string;
  name: string;
  price_cents: number;
  fee_cents: number;
  quantity: number;
  max_per_order: number;
  sales_start: Date | null;
  sales_end: Date | null;
  sold_count: number;
  held_count: number;
  seated: boolean;
  /** Live holds (unexpired pending orders); set by read queries, see `TICKET_TYPE_READ_COLUMNS`. */
  held_live?: number;
  created_at: Date;
}

export const TICKET_TYPE_COLUMNS =
  "t.id, t.event_id, t.name, t.price_cents, t.fee_cents, t.quantity, t.max_per_order, t.sales_start, " +
  "t.sales_end, t.sold_count, t.held_count, t.seated, t.created_at";

/**
 * For reads (P1, D17): adds `held_live`, computed from unexpired pending
 * orders, so `remaining` never counts an expired hold that hasn't been
 * released yet. Reads never lock or write.
 */
export const TICKET_TYPE_READ_COLUMNS = `${TICKET_TYPE_COLUMNS}, ${LIVE_HELD_SQL} AS held_live`;

/**
 * `ticket_type` shape (SPEC §2.6). R67: remaining = quantity − sold − held.
 * Write paths release expired holds first, so their `held_count` is live.
 */
export function ticketTypeView(row: TicketTypeRow) {
  return {
    id: row.id,
    event_id: row.event_id,
    name: row.name,
    price_cents: row.price_cents,
    fee_cents: row.fee_cents,
    seated: row.seated, // R221
    quantity: row.quantity,
    max_per_order: row.max_per_order,
    sales_start: isoSeconds(row.sales_start),
    sales_end: isoSeconds(row.sales_end),
    remaining: Math.max(0, row.quantity - row.sold_count - (row.held_live ?? row.held_count)),
    created_at: isoMillis(row.created_at),
  };
}

/**
 * An event of `orgId`, or 404 (unknown, malformed, or in another org: R12).
 * `forUpdate` locks the row so status checks and writes don't race publish/cancel.
 * It takes `FOR NO KEY UPDATE`: it still conflicts with order creation's
 * `FOR SHARE` and with itself, but not with the `FOR KEY SHARE` that foreign
 * keys to `events` take when pay, refund or check-in insert tickets or
 * webhook events while holding an order or ticket lock (F12 review: a plain
 * `FOR UPDATE` here deadlocked against them).
 */
export async function loadOrgEvent(
  db: Queryable,
  orgId: string,
  eventId: string,
  forUpdate = false,
): Promise<EventRow> {
  if (!isUuid(eventId)) throw errors.notFound();
  const { rows } = await db.query<EventRow>(
    `SELECT ${EVENT_COLUMNS} FROM events e WHERE e.id = $1 AND e.org_id = $2${
      forUpdate ? " FOR NO KEY UPDATE" : ""
    }`,
    [eventId, orgId],
  );
  const event = rows[0];
  if (!event) throw errors.notFound();
  return event;
}

/** All ticket types of an event, oldest first. */
export async function listTicketTypes(db: Queryable, eventId: string): Promise<TicketTypeRow[]> {
  const { rows } = await db.query<TicketTypeRow>(
    `SELECT ${TICKET_TYPE_READ_COLUMNS} FROM ticket_types t WHERE t.event_id = $1 ORDER BY t.seq`,
    [eventId],
  );
  return rows;
}

/** R54: no edits of any kind to a cancelled event. */
export function assertNotCancelled(event: EventRow): void {
  if (event.status === "cancelled") {
    throw errors.conflict("event_cancelled", "This event has been cancelled");
  }
}
