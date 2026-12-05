import type { FastifyInstance } from "fastify";
import { type Tx, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody, parseQuery } from "../http/validation.js";
import {
  assertNotCancelled,
  EVENT_COLUMNS,
  type EventRow,
  eventView,
  listTicketTypes,
  TICKET_TYPE_COLUMNS,
  type TicketTypeRow,
  ticketTypeView,
} from "../lib/events.js";
import {
  canSeeTeam,
  eventScope,
  type EventScope,
  leadsTeam,
  loadVisibleEvent,
  visibleEventParams,
  visibleEventSql,
} from "../lib/access.js";
import { lockAndReleaseExpiredHolds } from "../lib/inventory.js";
import { isValidTimeZone, resolveLocalTime } from "../lib/localtime.js";
import { isUuid, lockOrgRow } from "../lib/orgs.js";
import { loadTeam, rawTeamRef } from "../lib/teams.js";
import { cancelEventCascade } from "../lib/cancel.js";
import { emitWebhookEvent } from "../lib/webhooks.js";
import {
  createEventBody,
  createTicketTypeBody,
  patchEventBody,
  patchTicketTypeBody,
  publicEventsQuery,
} from "../schemas/index.js";

interface OrgParams {
  orgId: string;
}
interface EventParams extends OrgParams {
  eventId: string;
}
interface TicketTypeParams extends EventParams {
  ttId: string;
}

interface EventTimes {
  timezone: string;
  starts_at_local: string;
  ends_at_local: string;
  starts_at: Date;
  ends_at: Date;
}

/**
 * R55–R60: validate the zone, resolve both local times in it, and require
 * ends_at > starts_at. Zone and format errors are 400 validation_error; a time
 * skipped by DST is 400 invalid_local_time.
 */
export function resolveEventTimes(
  timezone: string,
  startsLocal: string,
  endsLocal: string,
): EventTimes {
  if (!isValidTimeZone(timezone)) {
    throw errors.validation("Unknown time zone", [
      { path: "timezone", message: "unknown time zone" },
    ]);
  }
  const resolved = (field: string, value: string) => {
    const r = resolveLocalTime(value, timezone);
    if (r.ok) return r;
    if (r.reason === "nonexistent") {
      throw errors.badRequest(
        "invalid_local_time",
        `${field} does not exist in ${timezone} (DST change)`,
      );
    }
    throw errors.validation("Invalid local time", [
      { path: field, message: "must be a valid YYYY-MM-DDTHH:MM" },
    ]);
  };
  const start = resolved("starts_at_local", startsLocal);
  const end = resolved("ends_at_local", endsLocal);
  if (end.utc.getTime() <= start.utc.getTime()) {
    throw errors.validation("ends_at must be after starts_at", [
      { path: "ends_at_local", message: "must be after starts_at_local" },
    ]);
  }
  return {
    timezone,
    starts_at_local: start.local,
    ends_at_local: end.local,
    starts_at: start.utc,
    ends_at: end.utc,
  };
}

/** R66: sales_end must be after sales_start when both are set. */
function checkSalesWindow(start: Date | null, end: Date | null): void {
  if (start && end && end.getTime() <= start.getTime()) {
    throw errors.validation("sales_end must be after sales_start", [
      { path: "sales_end", message: "must be after sales_start" },
    ]);
  }
}

const toDate = (v: string | null | undefined): Date | null | undefined =>
  v === undefined ? undefined : v === null ? null : new Date(v);

/**
 * R182: changing an event's team needs the owner role, or leading the
 * event's current team and the new one. Leads can't move an event to no team.
 */
export function mayMoveEvent(scope: EventScope, from: string | null, to: string | null): boolean {
  if (scope.role === "owner") return true;
  return to !== null && leadsTeam(scope, from) && leadsTeam(scope, to);
}

/** A non-null `team_id` in the body, well-formed or not (decides the D30 org lock). */
function sendsTeamId(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    (body as Record<string, unknown>).team_id != null
  );
}

/** F4: R28, R48–R62; F5: R63–R68 (ticket types). Cancel cascade is F12. */
export async function eventRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  /**
   * Owner or staff of the org (404 otherwise); the event locked FOR UPDATE,
   * 404 if not in the org or hidden from the caller (R176, D25).
   */
  async function orgEvent(
    tx: Tx,
    orgId: string,
    userId: string,
    eventId: string,
  ): Promise<{ scope: EventScope; event: EventRow }> {
    const scope = await eventScope(tx, orgId, userId);
    return { scope, event: await loadVisibleEvent(tx, scope, orgId, eventId, true) };
  }

  // R48, R19, R179–R181. Order (D26): 404 → 404 team → 403 → 400.
  app.post<{ Params: OrgParams }>("/orgs/:orgId/events", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    // 404 for non-members before the 400 of a malformed team_id (R13, D26).
    await eventScope(pool, orgId, userId);
    const teamRef = rawTeamRef(req.body, "team_id");
    const row = await withTx(pool, async (tx) => {
      // delta-1 (D30): FOR SHARE on the org row, so a team delete can't race this insert.
      if (teamRef) {
        await lockOrgRow(tx, orgId, "share");
        await loadTeam(tx, orgId, teamRef); // R180: 404 if not a team of this org
        // R181: staff in teams only for teams whose events they would cover.
        // Security review (low): re-read the scope under the org lock, so a
        // concurrent team change can't leave a stale "covers" decision.
        if (!canSeeTeam(await eventScope(tx, orgId, userId), teamRef)) {
          throw errors.forbidden("You can only create events for teams you cover");
        }
      }
      const body = parseBody(createEventBody, req.body);
      const t = resolveEventTimes(body.timezone, body.starts_at_local, body.ends_at_local);
      const { rows } = await tx.query<EventRow>(
        `INSERT INTO events AS e (org_id, title, description, timezone, starts_at_local, ends_at_local, starts_at, ends_at, team_id, tax_rate_bps)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${EVENT_COLUMNS}`,
        [
          orgId,
          body.title,
          body.description ?? "",
          t.timezone,
          t.starts_at_local,
          t.ends_at_local,
          t.starts_at,
          t.ends_at,
          teamRef ?? null,
          body.tax_rate_bps ?? 0,
        ],
      );
      return rows[0]!;
    });
    return reply.status(201).send({ event: eventView(row) });
  });

  // R49: every status, oldest first; R177: only events the caller can see.
  app.get<{ Params: OrgParams }>("/orgs/:orgId/events", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const access = await eventScope(pool, orgId, userId);
    const scope = `org-events:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<EventRow & { seq: number }>(
      `SELECT ${EVENT_COLUMNS}, e.seq FROM events e
        WHERE e.org_id = $1 AND e.seq > $2 AND ${visibleEventSql("e.team_id", 4)}
        ORDER BY e.seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1, ...visibleEventParams(access)],
    );
    return toPage(rows, page, scope, config.cursorSecret, eventView);
  });

  // R50: any status; R176: 404 if hidden.
  app.get<{ Params: EventParams }>("/orgs/:orgId/events/:eventId", async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    const scope = await eventScope(pool, orgId, userId);
    const event = await loadVisibleEvent(pool, scope, orgId, eventId);
    const tts = await listTicketTypes(pool, event.id);
    return { event: eventView(event), ticket_types: tts.map(ticketTypeView) };
  });

  // R51, R54, R57, R60: merge the sent fields and re-derive UTC times.
  // R179–R182 (D26): 404 event → 404 team → 403 move → 400 → 409.
  app.patch<{ Params: EventParams }>("/orgs/:orgId/events/:eventId", async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    return withTx(pool, async (tx) => {
      // D30: org row FOR SHARE before the event row (same order as create),
      // so a team delete can't race an event moving into the team.
      if (sendsTeamId(req.body)) await lockOrgRow(tx, orgId, "share");
      const { scope, event } = await orgEvent(tx, orgId, userId, eventId);
      // After the 404s: a malformed team_id is 400, never ahead of a hidden event (D26).
      const teamRef = rawTeamRef(req.body, "team_id");
      const moving = teamRef !== undefined && teamRef !== event.team_id;
      if (moving) {
        if (teamRef) await loadTeam(tx, orgId, teamRef); // R180
        if (!mayMoveEvent(scope, event.team_id, teamRef)) {
          throw errors.forbidden("Only owners, or leads of both teams, can move this event");
        }
      }
      const body = parseBody(patchEventBody, req.body);
      const t = resolveEventTimes(
        body.timezone ?? event.timezone,
        body.starts_at_local ?? event.starts_at_local,
        body.ends_at_local ?? event.ends_at_local,
      );
      assertNotCancelled(event);
      const { rows } = await tx.query<EventRow>(
        `UPDATE events AS e SET title = $2, description = $3, timezone = $4,
                starts_at_local = $5, ends_at_local = $6, starts_at = $7, ends_at = $8,
                team_id = $9, tax_rate_bps = $10
          WHERE e.id = $1
          RETURNING ${EVENT_COLUMNS}`,
        [
          event.id,
          body.title ?? event.title,
          body.description ?? event.description,
          t.timezone,
          t.starts_at_local,
          t.ends_at_local,
          t.starts_at,
          t.ends_at,
          moving ? teamRef : event.team_id,
          body.tax_rate_bps ?? event.tax_rate_bps,
        ],
      );
      return { event: eventView(rows[0]!) };
    });
  });

  // R52, R54: needs a ticket type; publishing again is a no-op.
  app.post<{ Params: EventParams }>("/orgs/:orgId/events/:eventId/publish", async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    return withTx(pool, async (tx) => {
      const { event } = await orgEvent(tx, orgId, userId, eventId);
      assertNotCancelled(event);
      if (event.status === "published") return { event: eventView(event) };
      const { rows: tts } = await tx.query(
        "SELECT 1 FROM ticket_types WHERE event_id = $1 LIMIT 1",
        [event.id],
      );
      if (tts.length === 0) {
        throw errors.conflict("no_ticket_types", "Add a ticket type before publishing");
      }
      const { rows } = await tx.query<EventRow>(
        `UPDATE events AS e SET status = 'published' WHERE e.id = $1 RETURNING ${EVENT_COLUMNS}`,
        [event.id],
      );
      return { event: eventView(rows[0]!) };
    });
  });

  // R53, R20, R54: owner only. F12 cascade (R69–R73, R213) in the same transaction.
  app.post<{ Params: EventParams }>("/orgs/:orgId/events/:eventId/cancel", async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    return withTx(pool, async (tx) => {
      const { scope, event } = await orgEvent(tx, orgId, userId, eventId);
      if (scope.role !== "owner") throw errors.forbidden("Only owners can cancel events");
      assertNotCancelled(event);
      // The event row is locked FOR NO KEY UPDATE (orgEvent): new orders wait, then 404.
      await cancelEventCascade(tx, event);
      const { rows } = await tx.query<EventRow>(
        `UPDATE events AS e SET status = 'cancelled', cancelled_at = now()
          WHERE e.id = $1 RETURNING ${EVENT_COLUMNS}`,
        [event.id],
      );
      const view = eventView(rows[0]!);
      // R72: after the order.refunded events, in the same transaction.
      await emitWebhookEvent(tx, {
        orgId: event.org_id,
        eventId: event.id,
        type: "event.cancelled",
        data: { event: view },
      });
      return { event: view };
    });
  });

  // R63, R65, R66, R54
  app.post<{ Params: EventParams }>(
    "/orgs/:orgId/events/:eventId/ticket-types",
    async (req, reply) => {
      const { userId } = caller(req);
      const { orgId, eventId } = req.params;
      const tt = await withTx(pool, async (tx) => {
        const { event } = await orgEvent(tx, orgId, userId, eventId);
        const body = parseBody(createTicketTypeBody, req.body);
        const salesStart = toDate(body.sales_start) ?? null;
        const salesEnd = toDate(body.sales_end) ?? null;
        checkSalesWindow(salesStart, salesEnd);
        assertNotCancelled(event);
        // R217: a seated type's quantity is its number of seats.
        const { rows } = await tx.query<TicketTypeRow>(
          `INSERT INTO ticket_types AS t (event_id, name, price_cents, quantity, max_per_order, sales_start, sales_end, fee_cents, seated)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING ${TICKET_TYPE_COLUMNS}`,
          [
            event.id,
            body.name,
            body.price_cents,
            body.seats ? body.seats.length : body.quantity,
            body.max_per_order ?? 10,
            salesStart,
            salesEnd,
            body.fee_cents ?? 0,
            body.seats !== undefined,
          ],
        );
        if (body.seats) {
          // R218: labels kept as sent, in the order sent.
          await tx.query(
            `INSERT INTO seats (ticket_type_id, label, position)
             SELECT $1, x.label, x.n FROM unnest($2::text[]) WITH ORDINALITY AS x(label, n)`,
            [rows[0]!.id, body.seats],
          );
        }
        return rows[0]!;
      });
      return reply.status(201).send({ ticket_type: ticketTypeView(tt) });
    },
  );

  // R64, R68, R54: changes only the fields sent; never below sold + held.
  app.patch<{ Params: TicketTypeParams }>(
    "/orgs/:orgId/events/:eventId/ticket-types/:ttId",
    async (req) => {
      const { userId } = caller(req);
      const { orgId, eventId, ttId } = req.params;
      return withTx(pool, async (tx) => {
        const { event } = await orgEvent(tx, orgId, userId, eventId);
        if (!isUuid(ttId)) throw errors.notFound();
        const { rows: found } = await tx.query<{ id: string }>(
          "SELECT id FROM ticket_types WHERE id = $1 AND event_id = $2",
          [ttId, event.id],
        );
        if (!found[0]) throw errors.notFound();
        // Lock the row (in the global id order, D17) and return expired holds
        // to stock, so the quantity check can't race a concurrent hold (R68, P1).
        await lockAndReleaseExpiredHolds(tx, [ttId]);
        const { rows: fresh } = await tx.query<TicketTypeRow>(
          `SELECT ${TICKET_TYPE_COLUMNS} FROM ticket_types t WHERE t.id = $1`,
          [ttId],
        );
        const tt = fresh[0]!;
        const body = parseBody(patchTicketTypeBody, req.body);
        const salesStart =
          body.sales_start === undefined ? tt.sales_start : toDate(body.sales_start)!;
        const salesEnd = body.sales_end === undefined ? tt.sales_end : toDate(body.sales_end)!;
        checkSalesWindow(salesStart ?? null, salesEnd ?? null);
        assertNotCancelled(event);
        // R220: a seated type's seats (and so its quantity) never change.
        if (tt.seated && body.quantity !== undefined) {
          throw errors.validation("A seated ticket type's quantity is its seats and can't change", [
            { path: "quantity", message: "not allowed on a seated ticket type" },
          ]);
        }
        const quantity = body.quantity ?? tt.quantity;
        if (quantity < tt.sold_count + tt.held_count) {
          throw errors.conflict(
            "quantity_below_sold",
            "quantity can't go below the tickets already sold or held",
          );
        }
        const { rows } = await tx.query<TicketTypeRow>(
          `UPDATE ticket_types AS t SET name = $2, price_cents = $3, quantity = $4,
                  max_per_order = $5, sales_start = $6, sales_end = $7, fee_cents = $8
            WHERE t.id = $1
            RETURNING ${TICKET_TYPE_COLUMNS}`,
          [
            tt.id,
            body.name ?? tt.name,
            body.price_cents ?? tt.price_cents,
            quantity,
            body.max_per_order ?? tt.max_per_order,
            salesStart,
            salesEnd,
            body.fee_cents ?? tt.fee_cents,
          ],
        );
        return { ticket_type: ticketTypeView(rows[0]!) };
      });
    },
  );

  // R61: published only, no auth, optional ?org=slug.
  app.get("/events", { config: { auth: "none" } }, async (req) => {
    const q = parseQuery(publicEventsQuery, req.query);
    const scope = `public-events:${q.org ?? ""}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    // $3 is the slug filter; NULL means every org. An unknown slug matches nothing.
    const { rows } = await pool.query<EventRow & { seq: number }>(
      `SELECT ${EVENT_COLUMNS}, e.seq FROM events e JOIN orgs o ON o.id = e.org_id
        WHERE e.status = 'published' AND e.seq > $1 AND ($3::text IS NULL OR o.slug = $3)
        ORDER BY e.seq LIMIT $2`,
      [page.afterSeq, page.limit + 1, q.org ?? null],
    );
    return toPage(rows, page, scope, config.cursorSecret, eventView);
  });

  // R62: published only; draft, cancelled and unknown are 404.
  app.get<{ Params: { eventId: string } }>(
    "/events/:eventId",
    { config: { auth: "none" } },
    async (req) => {
      const { eventId } = req.params;
      if (!isUuid(eventId)) throw errors.notFound();
      const { rows } = await pool.query<EventRow>(
        `SELECT ${EVENT_COLUMNS} FROM events e WHERE e.id = $1 AND e.status = 'published'`,
        [eventId],
      );
      const event = rows[0];
      if (!event) throw errors.notFound();
      const tts = await listTicketTypes(pool, event.id);
      return { event: eventView(event), ticket_types: tts.map(ticketTypeView) };
    },
  );
}
