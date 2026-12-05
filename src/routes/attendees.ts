import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { lockOrgRow } from "../lib/orgs.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { readFilePart } from "../http/multipart.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody, parseQuery } from "../http/validation.js";
import { visibleOrgEvent } from "../lib/access.js";
import { csvLine, parseCsv } from "../lib/csv.js";
import { lockAndReleaseExpiredHolds } from "../lib/inventory.js";
import { isoMillis } from "../lib/time.js";
import { generateTicketCode } from "../lib/tokens.js";
import { TICKET_COLUMNS, type TicketRow, ticketView } from "../lib/orders.js";
import { emitWebhookEvent, webhookTicketView } from "../lib/webhooks.js";
import { email as emailSchema, personName } from "../schemas/common.js";
import { attendeesQuery, checkInBody } from "../schemas/index.js";

/** F10: R124–R128 (check-in, attendees) and F13: R129–R135 (CSV) */
/** R133 */
const MAX_IMPORT_BYTES = 1_048_576;
const MAX_IMPORT_ROWS = 1000;
const EXPORT_BATCH = 1000;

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

  // R129–R133: complimentary tickets from a CSV. Order (SPEC §4): 401 → 404
  // → 400 (no `file`, not UTF-8, unparseable, bad header) / 413 (over
  // 1,048,576 bytes, then over 1,000 data rows) → 409 event_cancelled →
  // 409 sold_out (nothing created). Bad rows are reported, never a 400.
  app.post<{ Params: { orgId: string; eventId: string } }>(
    "/orgs/:orgId/events/:eventId/attendees/import",
    async (req) => {
      const { userId } = caller(req);
      const { orgId, eventId } = req.params;
      const event = await visibleOrgEvent(pool, orgId, userId, eventId); // R176
      const bytes = await readFilePart(req, "CSV", MAX_IMPORT_BYTES);
      if (bytes.length > MAX_IMPORT_BYTES) {
        throw errors.payloadTooLarge("A CSV import can be at most 1,048,576 bytes");
      }
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
      } catch {
        throw errors.validation("The file must be UTF-8");
      }
      // Header + one row past the limit is enough to answer 413.
      const table = parseCsv(text, MAX_IMPORT_ROWS + 1);
      if (!table) throw errors.validation("The file is not valid CSV (unterminated quote)");
      const [header, ...data] = table;
      const cols = (header ?? []).map((h) => h.trim().toLowerCase());
      const at = {
        email: cols.indexOf("email"),
        name: cols.indexOf("name"),
        tt: cols.indexOf("ticket_type"),
      };
      if (cols.length !== 3 || at.email < 0 || at.name < 0 || at.tt < 0) {
        throw errors.validation("The header row must be exactly email, name, ticket_type");
      }
      if (data.length > MAX_IMPORT_ROWS) {
        throw errors.payloadTooLarge("A CSV import can have at most 1,000 data rows");
      }

      const { rows: types } = await pool.query<{ id: string; name: string; seated: boolean }>(
        "SELECT id, name, seated FROM ticket_types WHERE event_id = $1",
        [event.id],
      );
      const errorsOut: { row: number; reason: string }[] = [];
      const valid: { email: string; name: string; tt: string }[] = [];
      data.forEach((cells, i) => {
        const row = i + 1;
        if (cells.length !== 3) return errorsOut.push({ row, reason: "expected 3 columns" });
        // NUL and other control characters can't be stored (R157): a row error.
        // eslint-disable-next-line no-control-regex -- matching control characters is the point
        if (cells.some((c) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(c))) {
          return errorsOut.push({ row, reason: "contains a control character" });
        }
        const em = emailSchema.safeParse(cells[at.email]!.trim());
        if (!em.success) return errorsOut.push({ row, reason: "invalid email" });
        const nm = personName.safeParse(cells[at.name]!);
        if (!nm.success) return errorsOut.push({ row, reason: "name must be 1-200 characters" });
        const matches = types.filter((t) => t.name === cells[at.tt]!.trim());
        if (matches.length === 0) return errorsOut.push({ row, reason: "unknown ticket_type" });
        if (matches.length > 1) return errorsOut.push({ row, reason: "ambiguous ticket_type" });
        // R229: seated types can't take comp tickets without a seat.
        if (matches[0]!.seated) return errorsOut.push({ row, reason: "seated ticket_type" });
        valid.push({ email: em.data, name: nm.data, tt: matches[0]!.id });
      });

      return withTx(pool, async (tx) => {
        // Security review (low): decide access again under the org row FOR
        // SHARE (as refunds do), so a staff member removed mid-request can't import.
        await lockOrgRow(tx, orgId, "share");
        await visibleOrgEvent(tx, orgId, userId, eventId);
        // Lock order as order create: event FOR SHARE → ticket types (sorted).
        const { rows: ev } = await tx.query<{ status: string }>(
          "SELECT status FROM events WHERE id = $1 FOR SHARE",
          [event.id],
        );
        if (ev[0]?.status === "cancelled") {
          throw errors.conflict("event_cancelled", "This event has been cancelled");
        }
        const need = new Map<string, number>();
        for (const v of valid) need.set(v.tt, (need.get(v.tt) ?? 0) + 1);
        const ids = [...need.keys()];
        await lockAndReleaseExpiredHolds(tx, ids);
        if (ids.length > 0) {
          const { rows: free } = await tx.query<{ id: string; free: number }>(
            `SELECT id, (quantity - sold_count - held_count)::int AS free
               FROM ticket_types WHERE id = ANY($1::uuid[])`,
            [ids],
          );
          // R132: all or nothing.
          if (free.some((t) => t.free < need.get(t.id)!)) {
            throw errors.conflict("sold_out", "Not enough tickets remain for this import");
          }
          // R130, R211: complimentary — no order, price/fee/tax 0, no ledger entry.
          await tx.query(
            `INSERT INTO tickets (event_id, ticket_type_id, order_id, holder_email, holder_name, code,
                                  price_paid_cents)
             SELECT $1, x.tt, NULL, x.email, x.name, x.code, 0
               FROM unnest($2::uuid[], $3::text[], $4::text[], $5::text[])
                    WITH ORDINALITY AS x(tt, email, name, code, n)
              ORDER BY x.n`,
            [
              event.id,
              valid.map((v) => v.tt),
              valid.map((v) => v.email),
              valid.map((v) => v.name),
              valid.map(() => generateTicketCode()),
            ],
          );
          await tx.query(
            `UPDATE ticket_types t SET sold_count = t.sold_count + x.n
               FROM unnest($1::uuid[], $2::int[]) AS x(id, n) WHERE t.id = x.id`,
            [ids, ids.map((id) => need.get(id)!)],
          );
        }
        return { imported: valid.length, errors: errorsOut };
      });
    },
  );

  // R134, R135, R241: every ticket of the event, every status, oldest first,
  // with the current holder; formula-safe cells (SPEC §4 "CSV export escaping").
  app.get<{ Params: { orgId: string; eventId: string } }>(
    "/orgs/:orgId/events/:eventId/attendees.csv",
    async (req, reply) => {
      const { userId } = caller(req);
      const { orgId, eventId } = req.params;
      const event = await visibleOrgEvent(pool, orgId, userId, eventId); // R176
      // Security review (medium): streamed in keyset batches, so memory stays
      // bounded however many tickets the event has.
      async function* lines(): AsyncGenerator<string> {
        yield csvLine([
          "ticket_id",
          "email",
          "name",
          "ticket_type",
          "seat",
          "status",
          "checked_in_at",
        ]);
        let after = 0;
        for (;;) {
          const { rows } = await pool.query<{
            id: string;
            holder_email: string;
            holder_name: string | null;
            tt_name: string;
            seat: string | null;
            status: string;
            checked_in_at: Date | null;
            seq: string;
          }>(
            `SELECT k.id, k.holder_email, k.holder_name, t.name AS tt_name, k.seat, k.status,
                    k.checked_in_at, k.seq
               FROM tickets k JOIN ticket_types t ON t.id = k.ticket_type_id
              WHERE k.event_id = $1 AND k.seq > $2 ORDER BY k.seq LIMIT $3`,
            [event.id, after, EXPORT_BATCH],
          );
          let chunk = "";
          for (const r of rows) {
            chunk += csvLine([
              r.id,
              r.holder_email,
              r.holder_name,
              r.tt_name,
              r.seat, // R230
              r.status,
              isoMillis(r.checked_in_at),
            ]);
          }
          if (chunk) yield chunk;
          if (rows.length < EXPORT_BATCH) return;
          after = Number(rows[rows.length - 1]!.seq);
        }
      }
      const body = Readable.from(lines());
      return reply
        .type("text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="attendees-${event.id}.csv"`)
        .header("x-content-type-options", "nosniff")
        .send(body);
    },
  );
}
