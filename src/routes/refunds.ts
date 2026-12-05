import type { FastifyInstance } from "fastify";
import { type Tx, withTx } from "../db/pool.js";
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
import { isUuid, requireMember, requireOwner } from "../lib/orgs.js";
import { isoMillis } from "../lib/time.js";
import { refundBody } from "../schemas/index.js";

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

      // 404: non-member, or an order that isn't in this org (R12); then 403 staff (R22).
      // Checked before the replay, so a caller who lost access can't replay.
      const role = await requireMember(pool, orgId, me.userId);
      if (!isUuid(orderId)) throw errors.notFound();
      const { rows: found } = await pool.query<{ id: string }>(
        "SELECT id FROM orders WHERE id = $1 AND org_id = $2",
        [orderId, orgId],
      );
      if (!found[0]) throw errors.notFound();
      if (role !== "owner") throw errors.forbidden("Only owners can issue refunds");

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

  // R112–R114: owner only; summary always covers the whole org.
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/ledger", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    await requireOwner(pool, orgId, userId);
    const scope = `ledger:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<LedgerRow>(
      `SELECT id, org_id, order_id, type, amount_cents, created_at, seq FROM ledger_entries
        WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    );
    const { rows: sums } = await pool.query<{ gross: number; refunded: number }>(
      `SELECT COALESCE(sum(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross,
              COALESCE(sum(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded
         FROM ledger_entries WHERE org_id = $1`,
      [orgId],
    );
    const { gross, refunded } = sums[0]!;
    return {
      ...toPage(rows, page, scope, config.cursorSecret, ledgerView),
      summary: { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded },
    };
  });
}

interface TicketState {
  id: string;
  ticket_type_id: string;
  status: "valid" | "void" | "checked_in";
  price_cents: number;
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
    `SELECT id, ticket_type_id, status, price_cents FROM tickets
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
  const amount = picked.reduce((sum, t) => sum + t.price_cents, 0);
  await lockTicketTypes(tx, [...new Set(picked.map((t) => t.ticket_type_id))]);
  await tx.query(
    `UPDATE tickets SET status = 'void', voided_at = now(), void_reason = 'refund'
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  // R107: refunded units go back on sale. F9 offers them to the waitlist first (R97).
  await tx.query(
    `UPDATE ticket_types t SET sold_count = t.sold_count - x.n
       FROM (SELECT ticket_type_id, count(*)::int AS n FROM tickets
              WHERE id = ANY($1::uuid[]) GROUP BY ticket_type_id) x
      WHERE t.id = x.ticket_type_id`,
    [ids],
  );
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
  // R111: order.refunded webhook is added with F11 (outbox in this transaction).
  const { order: orderView } = await orderWithTickets(tx, updated[0]!);
  return {
    refund: {
      id: refund.id,
      order_id: order.id,
      ticket_ids: [...ids].sort(),
      amount_cents: amount,
      created_at: isoMillis(refund.created_at),
    },
    order: orderView,
  };
}
