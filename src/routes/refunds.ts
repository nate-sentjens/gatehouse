import type { FastifyInstance } from "fastify";
import { releaseSeatsOfTickets } from "../lib/seats.js";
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
import { lockTicketTypes } from "../lib/inventory.js";
import { ORDER_COLUMNS, type OrderRow, orderWithTickets } from "../lib/orders.js";
import {
  canSeeTeam,
  eventScope,
  isLead,
  ledEventParams,
  ledEventSql,
  leadsTeam,
} from "../lib/access.js";
import { isUuid, lockOrgRow } from "../lib/orgs.js";
import { refundedAmount } from "../lib/pricing.js";
import { isoMillis } from "../lib/time.js";
import { emitOrderEvent } from "../lib/webhooks.js";
import { refundBody } from "../schemas/index.js";
import { promoteWaitlist } from "../lib/waitlist.js";

interface LedgerRow {
  id: string;
  org_id: string;
  order_id: string;
  type: "payment" | "refund";
  amount_cents: number;
  created_at: Date;
  seq: number;
}

/** `ledger_entry` shape (SPEC §2.6). */
const ledgerView = (r: LedgerRow) => ({
  id: r.id,
  org_id: r.org_id,
  order_id: r.order_id,
  type: r.type,
  amount_cents: r.amount_cents,
  created_at: isoMillis(r.created_at),
});

/** R110 (D7): refunds with the same order and the same set of tickets are the same request. */
export function refundFingerprint(orgId: string, orderId: string, ticketIds: string[]): string {
  const ids = [...new Set(ticketIds.map((i) => i.toLowerCase()))].sort();
  return JSON.stringify({
    path: `/api/orgs/${orgId.toLowerCase()}/orders/${orderId.toLowerCase()}/refunds`,
    ticket_ids: ids,
  });
}

/** F8: R104–R115 */
export async function refundRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  // R104–R111, R22
  app.post<{ Params: { orgId: string; orderId: string } }>(
    "/orgs/:orgId/orders/:orderId/refunds",
    async (req, reply) => {
      const me = caller(req);
      const { orgId, orderId } = req.params;

      // Review #8, D27, in order, all before the replay (so a caller who lost
      // access can't replay): 404 not a member → 404 order not in this org
      // (R12) → 404 the caller can't see the order's event (R176) → 403
      // neither owner nor a lead of that event (R22, R183).
      await assertMayRefund(pool, orgId, orderId, me.userId);

      // R110 (as R84): a completed same-key, same-body retry replays verbatim,
      // before the order-state and ticket checks.
      const header = req.headers["idempotency-key"];
      const parsed = refundBody.safeParse(req.body);
      if (isIdempotencyKey(header) && parsed.success) {
        const fp = refundFingerprint(orgId, orderId, parsed.data.ticket_ids);
        const replay = await completedResponse(pool, me.userId, "refund", header, fp);
        if (replay) return reply.status(replay.status).send(replay.body);
      }

      // 400
      const key = parseIdempotencyKey(header);
      const body = parseBody(refundBody, req.body);
      const fingerprint = refundFingerprint(orgId, orderId, body.ticket_ids);

      const result = await withTx(pool, async (tx): Promise<StoredResponse> => {
        // Security review (low): decide again under the org row FOR SHARE.
        // Team membership changes and event moves take it FOR UPDATE / FOR
        // SHARE first (D30), so a lead removed mid-request can't still refund.
        await lockOrgRow(tx, orgId, "share");
        await assertMayRefund(tx, orgId, orderId, me.userId);
        // F12 (D38, security review): the event FOR SHARE before the order, so
        // a refund never holds a late order's tickets while the cancel
        // cascade waits for them. Lock order: org → event → key → order.
        await tx.query(
          `SELECT 1 FROM events e JOIN orders o ON o.event_id = e.id
            WHERE o.id = $1 FOR SHARE OF e`,
          [orderId],
        );
        const prior = await claimKey(tx, me.userId, "refund", key, fingerprint);
        if (prior) return prior;
        const response: StoredResponse = {
          status: 201,
          body: await refundTickets(tx, orderId, body.ticket_ids),
        };
        await saveResponse(tx, me.userId, "refund", key, response);
        return response;
      });
      return reply.status(result.status).send(result.body);
    },
  );

  // R112–R115, R184, D27: owners see the whole org; a lead (not owner) sees
  // only entries of events they lead now, and every summary total covers the
  // same entries; staff who lead nothing get 403. One led-event predicate
  // (access.ts) filters the page, the entry sums and the ticket sums.
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/ledger", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const access = await eventScope(pool, orgId, userId);
    if (access.role !== "owner" && !isLead(access)) {
      throw errors.forbidden("Only owners and team leads can view the ledger");
    }
    const scope = `ledger:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    // $2 = whole org (owner), $3 = led team ids.
    const inScope = `($2::boolean OR ${ledEventSql("e.team_id", 3)})`;
    const filter = [orgId, access.role === "owner", ...ledEventParams(access)];
    const { rows } = await pool.query<LedgerRow>(
      `SELECT l.id, l.org_id, l.order_id, l.type, l.amount_cents, l.created_at, l.seq
         FROM ledger_entries l JOIN orders o ON o.id = l.order_id JOIN events e ON e.id = o.event_id
        WHERE l.org_id = $1 AND ${inScope} AND l.seq > $4 ORDER BY l.seq LIMIT $5`,
      [...filter, page.afterSeq, page.limit + 1],
    );
    const { rows: sums } = await pool.query<{ gross: number; refunded: number }>(
      `SELECT COALESCE(sum(l.amount_cents) FILTER (WHERE l.type = 'payment'), 0)::bigint AS gross,
              COALESCE(sum(l.amount_cents) FILTER (WHERE l.type = 'refund'), 0)::bigint AS refunded
         FROM ledger_entries l JOIN orders o ON o.id = l.order_id JOIN events e ON e.id = o.event_id
        WHERE l.org_id = $1 AND ${inScope}`,
      filter,
    );
    // R215 (D34): fees and tax charged and not refunded. Tickets exist only
    // for paid orders; a refund keeps the fee, an event cancel returns it.
    const { rows: kept } = await pool.query<{ fees: number; tax: number }>(
      `SELECT COALESCE(sum(k.fee_cents) FILTER (WHERE k.void_reason IS DISTINCT FROM 'event_cancelled'), 0)::bigint AS fees,
              COALESCE(sum(k.tax_cents) FILTER (WHERE k.status <> 'void'), 0)::bigint AS tax
         FROM tickets k JOIN events e ON e.id = k.event_id
        WHERE e.org_id = $1 AND k.order_id IS NOT NULL AND ${inScope}`,
      filter,
    );
    const { gross, refunded } = sums[0]!;
    const { fees, tax } = kept[0]!;
    return {
      ...toPage(rows, page, scope, config.cursorSecret, ledgerView),
      summary: {
        gross_cents: gross,
        refunded_cents: refunded,
        net_cents: gross - refunded,
        fees_cents: fees,
        tax_cents: tax,
      },
    };
  });
}

/**
 * Review #8, D27, in order: 404 not a member → 404 order not in this org
 * (R12) → 404 the caller can't see the order's event (R176) → 403 neither
 * owner nor a lead of that event (R22, R183).
 */
async function assertMayRefund(
  db: Queryable,
  orgId: string,
  orderId: string,
  userId: string,
): Promise<void> {
  const scope = await eventScope(db, orgId, userId);
  if (!isUuid(orderId)) throw errors.notFound();
  const { rows } = await db.query<{ team_id: string | null }>(
    `SELECT e.team_id FROM orders o JOIN events e ON e.id = o.event_id
      WHERE o.id = $1 AND o.org_id = $2`,
    [orderId, orgId],
  );
  const target = rows[0];
  if (!target || !canSeeTeam(scope, target.team_id)) throw errors.notFound();
  if (scope.role !== "owner" && !leadsTeam(scope, target.team_id)) {
    throw errors.forbidden("Only owners, or leads of this event, can issue refunds");
  }
}

interface TicketState {
  id: string;
  ticket_type_id: string;
  status: "valid" | "void" | "checked_in";
  price_paid_cents: number;
  fee_cents: number;
  tax_cents: number;
}

/**
 * R105–R109, R111, R113 in one transaction. Locks: order, then its tickets,
 * then their ticket types in id order (D17). Check-in locks only the ticket,
 * so a refund and a check-in of the same ticket serialise on its row and
 * never both succeed.
 * - 409 invalid_order_state unless the order is paid or partially refunded
 *   (checked first: SPEC §4).
 * - 400 for a ticket not in this order, then 409 already_refunded, then 409
 *   ticket_checked_in, evaluated over all tickets; nothing changes on failure.
 * - Void the tickets, return their units to stock (sold_count), write the
 *   refund, its tickets and one refund ledger entry, then set the order status.
 */
async function refundTickets(tx: Tx, orderId: string, ticketIds: string[]) {
  const { rows: orders } = await tx.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.id = $1 FOR UPDATE`,
    [orderId],
  );
  const order = orders[0]!;
  if (order.status !== "paid" && order.status !== "partially_refunded") {
    throw errors.conflict("invalid_order_state", "Only paid orders can be refunded");
  }
  const { rows: tickets } = await tx.query<TicketState>(
    `SELECT id, ticket_type_id, status, price_paid_cents, fee_cents, tax_cents FROM tickets
      WHERE order_id = $1 ORDER BY id FOR UPDATE`,
    [orderId],
  );
  const byId = new Map(tickets.map((t) => [t.id, t]));
  const chosen = ticketIds.map((id) => byId.get(id.toLowerCase()));
  if (chosen.some((t) => t === undefined)) {
    throw errors.validation("Every ticket must belong to this order", [
      { path: "ticket_ids", message: "ticket not in this order" },
    ]);
  }
  const picked = chosen as TicketState[];
  if (picked.some((t) => t.status === "void")) {
    throw errors.conflict("already_refunded", "A ticket has already been refunded");
  }
  if (picked.some((t) => t.status === "checked_in")) {
    throw errors.conflict("ticket_checked_in", "A checked-in ticket can't be refunded");
  }

  const ids = picked.map((t) => t.id);
  // R212, R214: each ticket pays back price_paid + tax; fees are kept.
  const amount = picked.reduce((sum, t) => sum + refundedAmount(t, "refund"), 0);
  await lockTicketTypes(tx, [...new Set(picked.map((t) => t.ticket_type_id))]);
  await tx.query(
    `UPDATE tickets SET status = 'void', voided_at = now(), void_reason = 'refund',
            refunded_cents = price_paid_cents + tax_cents
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  // R107: refunded units go back on sale, to the waitlist first (R97, R120).
  await tx.query(
    `UPDATE ticket_types t SET sold_count = t.sold_count - x.n
       FROM (SELECT ticket_type_id, count(*)::int AS n FROM tickets
              WHERE id = ANY($1::uuid[]) GROUP BY ticket_type_id) x
      WHERE t.id = x.ticket_type_id`,
    [ids],
  );
  await releaseSeatsOfTickets(tx, ids); // R222: a refunded seat is free again
  await promoteWaitlist(tx, [...new Set(picked.map((t) => t.ticket_type_id))]);
  const { rows: refunds } = await tx.query<{ id: string; created_at: Date }>(
    `INSERT INTO refunds (order_id, org_id, amount_cents) VALUES ($1, $2, $3)
     RETURNING id, created_at`,
    [order.id, order.org_id, amount],
  );
  const refund = refunds[0]!;
  // The unique ticket_id is the backstop for "refunded at most once" (R109).
  await tx.query(
    "INSERT INTO refund_tickets (refund_id, ticket_id) SELECT $1, unnest($2::uuid[])",
    [refund.id, ids],
  );
  await tx.query(
    `INSERT INTO ledger_entries (org_id, order_id, refund_id, type, amount_cents)
     VALUES ($1, $2, $3, 'refund', $4)`,
    [order.org_id, order.id, refund.id, amount],
  );
  // R108
  const allVoid = tickets.every((t) => t.status === "void" || ids.includes(t.id));
  const { rows: updated } = await tx.query<OrderRow>(
    `UPDATE orders o SET status = $2 WHERE o.id = $1 RETURNING ${ORDER_COLUMNS}`,
    [order.id, allVoid ? "refunded" : "partially_refunded"],
  );
  const refundView = {
    id: refund.id,
    order_id: order.id,
    ticket_ids: [...ids].sort(),
    amount_cents: amount,
    created_at: isoMillis(refund.created_at),
  };
  // R111, R144: outbox in the same transaction; data is {order, refund} (SPEC §4).
  await emitOrderEvent(tx, "order.refunded", updated[0]!, { refund: refundView });
  const { order: orderView } = await orderWithTickets(tx, updated[0]!);
  return { refund: refundView, order: orderView };
}
