import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parseBody } from "../http/validation.js";
import { visibleOrgEvent } from "../lib/access.js";
import { TICKET_COLUMNS, type TicketRow, ticketView } from "../lib/orders.js";
import { emitWebhookEvent, webhookTicketView } from "../lib/webhooks.js";
import { checkInBody } from "../schemas/index.js";
import { eventGuard, stub } from "./stub.js";

/** F10: R124–R128 (check-in, attendees) and F13: R129–R135 (CSV) */
export async function attendeeRoutes(app: FastifyInstance): Promise<void> {
  const { pool } = app.ctx;

  // R124–R126, R21. Built with F8: refund tests need checked-in tickets (R109).
  app.post<{ Params: { orgId: string; eventId: string } }>(
    "/orgs/:orgId/events/:eventId/check-in",
    async (req) => {
      const { userId } = caller(req);
      const { orgId, eventId } = req.params;
      const event = await visibleOrgEvent(pool, orgId, userId, eventId); // R176
      const body = parseBody(checkInBody, req.body);
      return withTx(pool, async (tx) => {
        // The ticket row lock serialises two scanners (R125) and a check-in
        // racing a refund of the same ticket (R109).
        const { rows } = await tx.query<TicketRow>(
          `SELECT ${TICKET_COLUMNS} FROM tickets k
            WHERE k.code = $1 AND k.event_id = $2 FOR UPDATE`,
          [body.code, event.id],
        );
        const ticket = rows[0];
        if (!ticket) throw errors.notFound("No ticket with this code for this event");
        if (ticket.status === "void") throw errors.conflict("ticket_void", "This ticket is void");
        if (ticket.status === "checked_in") {
          throw errors.conflict("already_checked_in", "This ticket is already checked in");
        }
        const { rows: updated } = await tx.query<TicketRow>(
          `UPDATE tickets k SET status = 'checked_in', checked_in_at = now()
            WHERE k.id = $1 RETURNING ${TICKET_COLUMNS}`,
          [ticket.id],
        );
        const checked = updated[0]!;
        // R144, R146: outbox in this transaction; the payload never carries the code.
        await emitWebhookEvent(tx, {
          orgId: event.org_id,
          eventId: event.id,
          type: "ticket.checked_in",
          data: { ticket: webhookTicketView(checked) },
        });
        return { ticket: ticketView(checked) };
      });
    },
  );

  const guard = eventGuard(pool);
  stub(app, "GET", "/orgs/:orgId/events/:eventId/attendees", "required", guard);
  stub(app, "POST", "/orgs/:orgId/events/:eventId/attendees/import", "required", guard);
  stub(app, "GET", "/orgs/:orgId/events/:eventId/attendees.csv", "required", guard);
}
