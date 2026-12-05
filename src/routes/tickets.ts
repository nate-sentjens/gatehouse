import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parseBody } from "../http/validation.js";
import { TICKET_COLUMNS, type TicketRow, ticketView } from "../lib/orders.js";
import { isUuid } from "../lib/orgs.js";
import { generateTicketCode } from "../lib/tokens.js";
import { emitWebhookEvent, webhookTicketView } from "../lib/webhooks.js";
import { transferBody } from "../schemas/index.js";

/**
 * F23 ticket transfers (delta-2: R231–R243, D36).
 *
 * The current holder is the caller whose email matches `holder_email`,
 * ignoring case; anyone else gets 404. A transfer locks only the ticket row,
 * selected by id *and* holder, so two transfers, a check-in with the old code
 * and a refund all serialise on that row: the loser re-reads it after the
 * lock and fails as if the winner had already happened (R242). The order is
 * never locked (refunds lock order → tickets).
 */
export async function ticketRoutes(app: FastifyInstance): Promise<void> {
  const { pool } = app.ctx;
  // R232
  app.get<{ Params: { ticketId: string } }>("/tickets/:ticketId", async (req) => {
    const me = caller(req);
    if (!isUuid(req.params.ticketId)) throw errors.notFound();
    const { rows } = await pool.query<TicketRow>(
      `SELECT ${TICKET_COLUMNS} FROM tickets k
        WHERE k.id = $1 AND lower(k.holder_email) = lower($2)`,
      [req.params.ticketId, me.email],
    );
    if (!rows[0]) throw errors.notFound();
    return { ticket: ticketView(rows[0]) };
  });

  // R231, R233–R238, R240; precedence SPEC §4: 404 → 400 → ticket_void →
  // ticket_checked_in → transfer_closed → transfer_limit_reached.
  app.post<{ Params: { ticketId: string } }>("/tickets/:ticketId/transfer", async (req) => {
    const me = caller(req);
    if (!isUuid(req.params.ticketId)) throw errors.notFound();
    return withTx(pool, async (tx) => {
      const { rows } = await tx.query<TicketRow>(
        `SELECT ${TICKET_COLUMNS} FROM tickets k
          WHERE k.id = $1 AND lower(k.holder_email) = lower($2) FOR UPDATE`,
        [req.params.ticketId, me.email],
      );
      const ticket = rows[0];
      if (!ticket) throw errors.notFound();
      const body = parseBody(transferBody, req.body);
      if (body.to_email.toLowerCase() === ticket.holder_email.toLowerCase()) {
        throw errors.validation("Invalid input", [
          { path: "to_email", message: "must differ from the current holder's email" },
        ]);
      }
      if (ticket.status === "void") throw errors.conflict("ticket_void", "This ticket is void");
      if (ticket.status === "checked_in") {
        throw errors.conflict("ticket_checked_in", "This ticket has been checked in");
      }
      const { rows: ev } = await tx.query<{ org_id: string; open: boolean }>(
        `SELECT org_id, (status = 'published' AND starts_at > clock_timestamp()) AS open
           FROM events WHERE id = $1`,
        [ticket.event_id],
      );
      if (!ev[0]?.open) {
        throw errors.conflict("transfer_closed", "Transfers are closed for this event");
      }
      if (ticket.transfer_count >= 3) {
        throw errors.conflict("transfer_limit_reached", "This ticket has been transferred 3 times");
      }
      // SPEC §4 (D36): the recipient's account name if they have one, else null.
      const { rows: named } = await tx.query<{ name: string }>(
        "SELECT name FROM users WHERE lower(email) = lower($1)",
        [body.to_email],
      );
      const { rows: moved } = await tx.query<TicketRow>(
        `UPDATE tickets k SET holder_email = $2, holder_name = $3, code = $4,
                transfer_count = transfer_count + 1
          WHERE k.id = $1 RETURNING ${TICKET_COLUMNS}`,
        [ticket.id, body.to_email, named[0]?.name ?? null, generateTicketCode()],
      );
      const updated = moved[0]!;
      // R240: same transaction; no code in the payload (R146).
      await emitWebhookEvent(tx, {
        orgId: ev[0].org_id,
        eventId: updated.event_id,
        type: "ticket.transferred",
        data: {
          ticket: webhookTicketView(updated),
          from_email: ticket.holder_email,
          to_email: updated.holder_email,
        },
      });
      // SPEC §4: the response has no code (the caller no longer holds it).
      return { ticket: ticketView(updated, { code: false }) };
    });
  });
}
