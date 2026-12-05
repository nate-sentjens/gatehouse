import type { FastifyInstance } from "fastify";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { isUuid } from "../lib/orgs.js";
import { SEAT_STATUS_SQL } from "../lib/seats.js";

/**
 * R222: the seat map of a seated ticket type of a published event (public),
 * `{label, status}` in the order the seats were created. A seat held by a
 * pending order past `expires_at` reads as available (D35). Unpublished
 * event, a type of another event, or an unseated type → 404.
 */
export async function seatRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;
  app.get<{ Params: { eventId: string; ttId: string } }>(
    "/events/:eventId/ticket-types/:ttId/seats",
    { config: { auth: "none" } },
    async (req) => {
      const { eventId, ttId } = req.params;
      if (!isUuid(eventId) || !isUuid(ttId)) throw errors.notFound();
      const { rows: tt } = await pool.query<{ id: string }>(
        `SELECT t.id FROM ticket_types t JOIN events e ON e.id = t.event_id
          WHERE t.id = $1 AND e.id = $2 AND e.status = 'published' AND t.seated`,
        [ttId, eventId],
      );
      if (!tt[0]) throw errors.notFound();
      const scope = `seats:${ttId.toLowerCase()}`;
      const page = parsePageParams(
        req.query as Record<string, unknown>,
        scope,
        config.cursorSecret,
      );
      const { rows } = await pool.query<{ label: string; status: string; seq: number }>(
        `SELECT s.label, ${SEAT_STATUS_SQL} AS status, s.position AS seq
           FROM seats s LEFT JOIN orders o ON o.id = s.order_id
          WHERE s.ticket_type_id = $1 AND s.position > $2
          ORDER BY s.position LIMIT $3`,
        [ttId, page.afterSeq, page.limit + 1],
      );
      return toPage(rows, page, scope, config.cursorSecret, (r) => ({
        label: r.label,
        status: r.status,
      }));
    },
  );
}
