import type { FastifyInstance } from "fastify";
import { type Queryable, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { lockAndReleaseExpiredHolds } from "../lib/inventory.js";
import { isUuid } from "../lib/orgs.js";

interface Params {
  eventId: string;
  ttId: string;
}

/**
 * 404 unless the event is published and the ticket type belongs to it
 * (R116, SPEC §4 rows 536, 540). Returns whether the event has started.
 */
async function publishedType(db: Queryable, p: Params): Promise<{ started: boolean }> {
  if (!isUuid(p.eventId) || !isUuid(p.ttId)) throw errors.notFound();
  const { rows } = await db.query<{ started: boolean }>(
    `SELECT e.starts_at <= clock_timestamp() AS started
       FROM ticket_types t JOIN events e ON e.id = t.event_id
      WHERE t.id = $1 AND e.id = $2 AND e.status = 'published'`,
    [p.ttId, p.eventId],
  );
  if (!rows[0]) throw errors.notFound();
  return rows[0];
}

/** R117: dense, first come first served: 1 + the number of entries ahead. */
async function positionOf(db: Queryable, ttId: string, userId: string): Promise<number | null> {
  const { rows } = await db.query<{ position: number }>(
    `SELECT (SELECT count(*)::int FROM waitlist_entries a
              WHERE a.ticket_type_id = w.ticket_type_id AND a.seq <= w.seq) AS position
       FROM waitlist_entries w WHERE w.ticket_type_id = $1 AND w.user_id = $2`,
    [ttId, userId],
  );
  return rows[0]?.position ?? null;
}

/** F9: R97, R116–R123 (promotion itself: src/lib/waitlist.ts). */
export async function waitlistRoutes(app: FastifyInstance): Promise<void> {
  const { pool } = app.ctx;
  const path = "/events/:eventId/ticket-types/:ttId/waitlist";

  // R116, R117. Order (SPEC §4 row 536): 404 → sales_closed → already_on_waitlist → not_sold_out.
  app.post<{ Params: Params }>(path, async (req, reply) => {
    const { userId } = caller(req);
    const position = await withTx(pool, async (tx) => {
      const { started } = await publishedType(tx, req.params);
      if (started) throw errors.conflict("sales_closed", "The event has started");
      // The ticket-type lock serialises joins (dense positions, R117), and
      // releasing expired holds first makes `remaining` exact (and promotes).
      await lockAndReleaseExpiredHolds(tx, [req.params.ttId]);
      if ((await positionOf(tx, req.params.ttId, userId)) !== null) {
        throw errors.conflict("already_on_waitlist", "You are already on this waitlist");
      }
      const { rows } = await tx.query<{ remaining: number }>(
        "SELECT (quantity - sold_count - held_count)::int AS remaining FROM ticket_types WHERE id = $1",
        [req.params.ttId],
      );
      if (rows[0]!.remaining > 0) {
        throw errors.conflict("not_sold_out", "Tickets are still available");
      }
      // The primary key backs up "joining twice" (D19 maps it to already_on_waitlist).
      await tx.query("INSERT INTO waitlist_entries (ticket_type_id, user_id) VALUES ($1, $2)", [
        req.params.ttId,
        userId,
      ]);
      return (await positionOf(tx, req.params.ttId, userId))!;
    });
    return reply.status(201).send({ position });
  });

  // R118: leaving moves everyone behind up (positions are computed).
  app.delete<{ Params: Params }>(path, async (req, reply) => {
    const { userId } = caller(req);
    await publishedType(pool, req.params);
    const { rowCount } = await pool.query(
      "DELETE FROM waitlist_entries WHERE ticket_type_id = $1 AND user_id = $2",
      [req.params.ttId, userId],
    );
    if (!rowCount) throw errors.notFound("You are not on this waitlist");
    return reply.status(204).send();
  });

  // R119
  app.get<{ Params: Params }>(`${path}/me`, async (req) => {
    const { userId } = caller(req);
    await publishedType(pool, req.params);
    const position = await positionOf(pool, req.params.ttId, userId);
    if (position === null) throw errors.notFound("You are not on this waitlist");
    return { position };
  });
}
