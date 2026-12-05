import { z } from "zod";

/** Shared field rules (SPEC.md §2.5 and the §4 decisions table). */

/** IDs are UUIDs (D4). */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id in a JSON body: anything but a UUID is 400 `validation_error`. */
export const id = z.string().regex(UUID_RE, "must be a UUID");

/** Minimal email check: one `@`, non-empty parts, no whitespace, <= 254 chars. */
export const email = z
  .string()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+$/, "must be an email address");

export const personName = z.string().trim().min(1).max(200);

/** R56: wall-clock time without offset, `YYYY-MM-DDTHH:MM` (seconds optional). */
export const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, "must be YYYY-MM-DDTHH:MM with no offset");

/** R66: a UTC instant; requires `Z` or an explicit offset. */
export const utcTimestamp = z
  .string()
  .max(40)
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/,
    "must be an ISO 8601 timestamp with Z or an offset",
  )
  .refine((s) => !Number.isNaN(Date.parse(s)), "must be a valid timestamp");

/** R83: 1 to 255 printable ASCII characters. */
export const idempotencyKey = z
  .string()
  .regex(/^[\x20-\x7E]{1,255}$/, "must be 1 to 255 printable ASCII characters");

export const role = z.enum(["owner", "staff"]);

/** R144 */
export const WEBHOOK_EVENT_TYPES = [
  "order.paid",
  "order.refunded",
  "ticket.checked_in",
  "waitlist.promoted",
  "event.cancelled",
  // delta-2 (R240)
  "ticket.transferred",
] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];
