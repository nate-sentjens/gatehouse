import type { FastifyInstance } from "fastify";
import { withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { eventScope, loadVisibleEvent } from "../lib/access.js";
import { detectImageType } from "../lib/images.js";
import { isUuid } from "../lib/orgs.js";

/** R137: 5 MB. The multipart plugin's file limit (src/app.ts) is this + 1. */
const MAX_COVER_BYTES = 5_242_880;

interface EventParams {
  orgId: string;
  eventId: string;
}

/**
 * F14 cover images (R136–R139). One cover per event in `event_covers`; a new
 * upload replaces it in place, and `events.cover_updated_at` makes
 * `cover_url` non-null. Upload order: 401 → 404 (hidden or unknown event,
 * R176) → 400 (no `file` part, or not PNG/JPEG by content) / 413 (over
 * 5,242,880 bytes) → 409 `event_cancelled`.
 */
export async function coverRoutes(app: FastifyInstance): Promise<void> {
  const { pool } = app.ctx;

  // R136, R137
  app.put<{ Params: EventParams }>("/orgs/:orgId/events/:eventId/cover", async (req) => {
    const { userId } = caller(req);
    const { orgId, eventId } = req.params;
    const scope = await eventScope(pool, orgId, userId);
    const event = await loadVisibleEvent(pool, scope, orgId, eventId);

    if (!req.isMultipart()) {
      throw errors.validation("Send the image as multipart/form-data in a `file` field", [
        { path: "file", message: "required" },
      ]);
    }
    const part = await req.file();
    if (!part || part.fieldname !== "file") {
      throw errors.validation("Send the image in a `file` field", [
        { path: "file", message: "required" },
      ]);
    }
    // The multipart limit is MAX + 1 bytes, so an oversize file is either
    // truncated (toBuffer throws FST_REQ_FILE_TOO_LARGE → 413) or exactly
    // one byte over.
    const bytes = await part.toBuffer();
    if (bytes.length > MAX_COVER_BYTES) {
      throw errors.payloadTooLarge("A cover image can be at most 5,242,880 bytes");
    }
    const type = detectImageType(bytes);
    if (!type) {
      throw errors.badRequest("unsupported_media_type", "Only PNG and JPEG images are accepted");
    }

    return withTx(pool, async (tx) => {
      // Locked FOR NO KEY UPDATE (the UPDATE below needs it anyway): with FOR
      // SHARE, two concurrent uploads both held it and deadlocked upgrading.
      // Also keeps a concurrent cancel from slipping in between.
      const { rows } = await tx.query<{ status: string }>(
        "SELECT status FROM events WHERE id = $1 FOR NO KEY UPDATE",
        [event.id],
      );
      if (rows[0]?.status === "cancelled") {
        throw errors.conflict("event_cancelled", "This event has been cancelled");
      }
      await tx.query(
        `INSERT INTO event_covers (event_id, content_type, data) VALUES ($1, $2, $3)
         ON CONFLICT (event_id) DO UPDATE
           SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()`,
        [event.id, type, bytes],
      );
      await tx.query("UPDATE events SET cover_updated_at = now() WHERE id = $1", [event.id]);
      return { cover_url: `/api/events/${event.id}/cover` };
    });
  });

  // R138: public, published events only; 404 when there's no cover.
  app.get<{ Params: { eventId: string } }>(
    "/events/:eventId/cover",
    { config: { auth: "none" } },
    async (req, reply) => {
      if (!isUuid(req.params.eventId)) throw errors.notFound();
      const { rows } = await pool.query<{ content_type: string; data: Buffer }>(
        `SELECT c.content_type, c.data FROM event_covers c JOIN events e ON e.id = c.event_id
        WHERE e.id = $1 AND e.status = 'published'`,
        [req.params.eventId],
      );
      const cover = rows[0];
      if (!cover) throw errors.notFound();
      return reply
        .type(cover.content_type)
        .header("cache-control", "no-cache")
        .header("x-content-type-options", "nosniff")
        .send(cover.data);
    },
  );
}
