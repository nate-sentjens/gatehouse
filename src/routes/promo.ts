import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import { eventScope, loadVisibleEvent } from "../lib/access.js";
import { isUuid } from "../lib/orgs.js";
import { PROMO_COLUMNS, type PromoRow, promoView, releaseStaleRedemptions } from "../lib/promo.js";
import { createPromoBody, patchPromoBody } from "../schemas/index.js";

interface EventParams {
  orgId: string;
  eventId: string;
}

/**
 * F21 organizer routes (delta-2: R188–R195, R244). Owners and staff who can
 * see the event (D25: hidden → 404). Order: 401 → 404 → 400 → 409.
 */
export async function promoRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;
  const base = "/orgs/:orgId/events/:eventId/promo-codes";

  // R188, R191–R194
  app.post<{ Params: EventParams }>(base, async (req, reply) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    const scope = await eventScope(pool, orgId, userId);
    const event = await loadVisibleEvent(pool, scope, orgId, eventId);
    const body = parseBody(createPromoBody, req.body);
    const typeIds = [...new Set((body.ticket_type_ids ?? []).map((t) => t.toLowerCase()))];
    if (typeIds.length > 0) {
      const { rows } = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM ticket_types WHERE event_id = $1 AND id = ANY($2::uuid[])",
        [event.id, typeIds],
      );
      if (rows[0]!.n !== typeIds.length) {
        throw errors.validation("ticket_type_ids must be ticket types of this event", [
          { path: "ticket_type_ids", message: "not a ticket type of this event" },
        ]);
      }
    }
    if (event.status === "cancelled") {
      throw errors.conflict("event_cancelled", "This event has been cancelled");
    }
    const { rows } = await pool.query<PromoRow>(
      `INSERT INTO promo_codes AS p (event_id, code, discount_type, discount_value, max_redemptions,
                                     ticket_type_ids, starts_at, ends_at, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT ON CONSTRAINT promo_codes_event_code_key DO NOTHING
       RETURNING ${PROMO_COLUMNS}`,
      [
        event.id,
        body.code.toUpperCase(),
        body.discount_type,
        body.discount_value,
        body.max_redemptions ?? null,
        typeIds,
        body.starts_at ?? null,
        body.ends_at ?? null,
        body.active ?? true,
      ],
    );
    if (!rows[0])
      throw errors.conflict("promo_code_taken", "This code is already used for this event");
    return reply.status(201).send({ promo_code: promoView(rows[0]) });
  });

  // R189: oldest first, paginated.
  app.get<{ Params: EventParams }>(base, async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    const scope = await eventScope(pool, orgId, userId);
    const event = await loadVisibleEvent(pool, scope, orgId, eventId);
    const cursorScope = `promo:${event.id}`;
    const page = parsePageParams(
      req.query as Record<string, unknown>,
      cursorScope,
      config.cursorSecret,
    );
    const { rows } = await pool.query<PromoRow>(
      `SELECT ${PROMO_COLUMNS} FROM promo_codes p
        WHERE p.event_id = $1 AND p.seq > $2 ORDER BY p.seq LIMIT $3`,
      [event.id, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, cursorScope, config.cursorSecret, promoView);
  });

  // R190, R195: under the code's row lock, so the cap check can't race a redemption.
  app.patch<{ Params: EventParams & { promoId: string } }>(`${base}/:promoId`, async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId, promoId } = req.params;
    const scope = await eventScope(pool, orgId, userId);
    const event = await loadVisibleEvent(pool, scope, orgId, eventId);
    if (!isUuid(promoId)) throw errors.notFound();
    return withTx(pool, async (tx) => {
      const { rows } = await tx.query<PromoRow>(
        `SELECT ${PROMO_COLUMNS} FROM promo_codes p WHERE p.id = $1 AND p.event_id = $2 FOR UPDATE`,
        [promoId, event.id],
      );
      const found = rows[0];
      if (!found) throw errors.notFound();
      const body = parseBody(patchPromoBody, req.body);
      // Row 605: unswept expired orders don't count towards `redemptions`.
      await releaseStaleRedemptions(tx, found.id);
      const { rows: fresh } = await tx.query<PromoRow>(
        `SELECT ${PROMO_COLUMNS} FROM promo_codes p WHERE p.id = $1`,
        [found.id],
      );
      const promo = fresh[0]!;
      const endsAt =
        body.ends_at === undefined
          ? promo.ends_at
          : body.ends_at === null
            ? null
            : new Date(body.ends_at);
      if (endsAt && promo.starts_at && endsAt <= promo.starts_at) {
        throw errors.validation("ends_at must be after starts_at", [
          { path: "ends_at", message: "must be after starts_at" },
        ]);
      }
      if (event.status === "cancelled") {
        throw errors.conflict("event_cancelled", "This event has been cancelled");
      }
      const max = body.max_redemptions === undefined ? promo.max_redemptions : body.max_redemptions;
      if (max !== null && max < promo.redemptions) {
        throw errors.conflict(
          "max_redemptions_below_used",
          "max_redemptions can't be lower than the current redemptions",
        );
      }
      const { rows: updated } = await tx.query<PromoRow>(
        `UPDATE promo_codes p SET max_redemptions = $2, ends_at = $3, active = $4
          WHERE p.id = $1 RETURNING ${PROMO_COLUMNS}`,
        [promo.id, max, endsAt, body.active ?? promo.active],
      );
      return { promo_code: promoView(updated[0]!) };
    });
  });
}
