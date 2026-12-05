import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody, parseQuery } from "../http/validation.js";
import { visibleOrgEvent } from "../lib/access.js";
import { TICKET_COLUMNS, type TicketRow, ticketView } from "../lib/orders.js";
import { emitWebhookEvent, webhookTicketView } from "../lib/webhooks.js";
import { attendeesQuery, checkInBody } from "../schemas/index.js";
import { eventGuard, stub } from "./stub.js";

/** F10: R124–R128 (check-in, attendees) and F13: R129–R135 (CSV) */
export async function attendeeRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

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

  // R127, R128: every ticket of the event, every status, oldest first, with
  // the current holder (R241) and its code (staff may see it, SPEC §4).
  // ?q= is a case-insensitive substring of the holder's name or email, with
  // %, _ and \ escaped so they match literally.
  app.get<{ Params: { orgId: string; eventId: string } }>(
    "/orgs/:orgId/events/:eventId/attendees",
    async (req) => {
      const { userId } = caller(req);
      const { orgId, eventId } = req.params;
      const event = await visibleOrgEvent(pool, orgId, userId, eventId); // R176
      const q = parseQuery(attendeesQuery, req.query).q ?? "";
      // The cursor is bound to the event and the search, so it can't be replayed on another.
      const scope = `attendees:${event.id}:${q}`;
      const page = parsePageParams(
        req.query as Record<string, unknown>,
        scope,
        config.cursorSecret,
      );
      const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      const { rows } = await pool.query<TicketRow & { seq: number }>(
        `SELECT ${TICKET_COLUMNS}, k.seq FROM tickets k
          WHERE k.event_id = $1 AND k.seq > $2
            AND ($4 = '%%' OR k.holder_email ILIKE $4 ESCAPE '\\'
                 OR coalesce(k.holder_name, '') ILIKE $4 ESCAPE '\\')
          ORDER BY k.seq LIMIT $3`,
        [event.id, page.afterSeq, page.limit + 1, pattern],
      );
      return toPage(rows, page, scope, config.cursorSecret, (t) => ticketView(t));
    },
  );

  const guard = eventGuard(pool);
  stub(app, "POST", "/orgs/:orgId/events/:eventId/attendees/import", "required", guard);
  stub(app, "GET", "/orgs/:orgId/events/:eventId/attendees.csv", "required", guard);
}
