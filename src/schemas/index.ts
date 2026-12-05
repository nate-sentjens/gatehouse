import { z } from "zod";
import {
  email,
  id,
  localDateTime,
  personName,
  role,
  utcTimestamp,
  WEBHOOK_EVENT_TYPES,
} from "./common.js";

/**
 * Request body schemas, one per route that takes a body. All are strict:
 * unknown fields are a 400 (DECISIONS D1). Handlers call
 * `parseBody(schema, req.body)` after auth and resource checks (R13).
 */

// ---- auth (R29, R30, R33)
export const registerBody = z.strictObject({
  email,
  // R33: "10 to 1,024 characters", counted in code points (not UTF-16 units).
  password: z
    .string()
    .max(4096)
    .refine((p) => {
      const n = [...p].length;
      return n >= 10 && n <= 1024;
    }, "must be 10 to 1024 characters"),
  name: personName,
});
export const loginBody = z.strictObject({
  email: z.string().max(254),
  password: z.string().max(4096),
});

// ---- orgs and members (R39, R40, R44, R45)
export const createOrgBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9-]{3,40}$/, "3 to 40 lowercase letters, digits or hyphens"),
});
export const addMemberBody = z.strictObject({ email, role });

/** R231, R235: `to_email` required, a valid email (equality with the holder is checked in the handler). */
export const transferBody = z.strictObject({ to_email: email });
export const patchMemberBody = z.strictObject({ role });

// ---- events (R48, R51, R55–R60)
const eventFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().max(10_000),
  timezone: z.string().min(1).max(64),
  starts_at_local: localDateTime,
  ends_at_local: localDateTime,
  // delta-2 (R204)
  tax_rate_bps: z.int().min(0).max(2500),
};
// delta-1 (R179): `team_id` is a team of the org, or null for no team.
const teamRef = id.nullable();
export const createEventBody = z.strictObject({
  ...eventFields,
  team_id: teamRef.optional(),
  description: eventFields.description.optional(),
  tax_rate_bps: eventFields.tax_rate_bps.optional(),
});
export const patchEventBody = z.strictObject({
  team_id: teamRef.optional(),
  title: eventFields.title.optional(),
  description: eventFields.description.optional(),
  timezone: eventFields.timezone.optional(),
  starts_at_local: eventFields.starts_at_local.optional(),
  ends_at_local: eventFields.ends_at_local.optional(),
  tax_rate_bps: eventFields.tax_rate_bps.optional(),
});

// ---- ticket types (R63–R66)
const ticketTypeFields = {
  name: z.string().trim().min(1).max(200),
  price_cents: z.int().min(0).max(100_000_000),
  quantity: z.int().min(1).max(1_000_000),
  max_per_order: z.int().min(1).max(1000),
  sales_start: utcTimestamp.nullable(),
  sales_end: utcTimestamp.nullable(),
  // delta-2 (R203)
  fee_cents: z.int().min(0).max(100_000_000),
};
// delta-2 (R217, R218, D35): 1–5,000 labels of 1–10 letters, digits, hyphens,
// unique ignoring case.
export const seatLabel = z
  .string()
  .regex(/^[A-Za-z0-9-]{1,10}$/, "1-10 letters, digits or hyphens");
const seatList = z
  .array(seatLabel)
  .min(1)
  .max(5000)
  .refine((l) => new Set(l.map((x) => x.toLowerCase())).size === l.length, {
    message: "seat labels must be unique (ignoring case)",
  });
export const createTicketTypeBody = z
  .strictObject({
    name: ticketTypeFields.name,
    price_cents: ticketTypeFields.price_cents,
    quantity: ticketTypeFields.quantity.optional(),
    seats: seatList.optional(),
    max_per_order: ticketTypeFields.max_per_order.optional(),
    sales_start: ticketTypeFields.sales_start.optional(),
    sales_end: ticketTypeFields.sales_end.optional(),
    fee_cents: ticketTypeFields.fee_cents.optional(),
  })
  .refine((b) => (b.quantity === undefined) !== (b.seats === undefined), {
    // R219: exactly one of seats or quantity.
    message: "send either seats or quantity",
    path: ["quantity"],
  });
export const patchTicketTypeBody = z.strictObject({
  name: ticketTypeFields.name.optional(),
  price_cents: ticketTypeFields.price_cents.optional(),
  quantity: ticketTypeFields.quantity.optional(),
  max_per_order: ticketTypeFields.max_per_order.optional(),
  sales_start: ticketTypeFields.sales_start.optional(),
  sales_end: ticketTypeFields.sales_end.optional(),
  fee_cents: ticketTypeFields.fee_cents.optional(),
});

// ---- orders and payments (R74, R78, R88)
export const createOrderBody = z.strictObject({
  items: z
    .array(
      z
        .strictObject({
          ticket_type_id: id,
          // Upper bound is only a sanity cap; max_per_order (<= 1000) gives the specific 400.
          quantity: z.int().min(1).max(1_000_000).optional(),
          // delta-2 (R223): labels of a seated type instead of quantity.
          seats: z.array(seatLabel).min(1).max(1000).optional(),
        })
        .refine((l) => (l.quantity === undefined) !== (l.seats === undefined), {
          message: "send either seats or quantity",
          path: ["quantity"],
        }),
    )
    .min(1)
    .max(100),
  // delta-2 (R196): one code per order; unknown codes are 400 invalid_promo_code.
  // null is the same as absent (final audit): same fingerprint, no code.
  promo_code: z.string().min(1).max(64).nullable().optional(),
});
// R90: any string other than the two test cards is 400 invalid_card (not
// validation_error), so no length cap here; the 1 MB body limit bounds it.
// A card_number that isn't a string is also invalid_card ("Any other value");
// a missing card_number or body stays validation_error.
export const payBody = z.strictObject({
  card_number: z.unknown().refine((v) => v !== undefined, { message: "required" }),
});

// ---- refunds (R104)
export const refundBody = z.strictObject({
  // SPEC §4: empty, duplicate or non-string ids are 400 validation_error.
  ticket_ids: z
    .array(id)
    .min(1)
    .max(1000)
    .refine(
      (ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length,
      "duplicate ticket ids",
    ),
});

// ---- check-in (R124)
export const checkInBody = z.strictObject({ code: z.string().min(1).max(256) });

// ---- webhooks (R140, R144, R151)
export const createWebhookBody = z.strictObject({
  url: z.string().min(1).max(2048),
  // SPEC §4: empty, unknown or duplicate types are 400.
  events: z
    .array(z.enum(WEBHOOK_EVENT_TYPES))
    .min(1)
    .max(WEBHOOK_EVENT_TYPES.length)
    .refine((e) => new Set(e).size === e.length, "duplicate event types"),
});

// ---- query strings (non-strict; pagination is parsed separately)
export const publicEventsQuery = z.object({ org: z.string().max(64).optional() });
export const attendeesQuery = z.object({ q: z.string().max(200).optional() });

// ---- teams (delta-1: R159–R171)
const teamName = z.string().trim().min(1).max(200);
export const createTeamBody = z.strictObject({
  name: teamName,
  parent_team_id: id.nullable().optional(),
});
export const patchTeamBody = z
  .strictObject({ name: teamName.optional(), parent_team_id: id.nullable().optional() })
  .refine(
    (b) => b.name !== undefined || b.parent_team_id !== undefined,
    "name or parent_team_id required",
  );
export const addTeamMemberBody = z.strictObject({
  user_id: id,
  role: z.enum(["lead", "member"]),
});

// ---- promo codes (delta-2: R188–R195)
const promoCode = z.string().regex(/^[A-Za-z0-9-]{4,32}$/, "4 to 32 letters, digits or hyphens");
const promoWindowEnd = utcTimestamp.nullable();

export const createPromoBody = z
  .strictObject({
    code: promoCode,
    discount_type: z.enum(["percent", "amount"]),
    // Upper bound for `amount` is a sanity cap at the max ticket price.
    // SPEC: at least 1 for amount; the cap is only the 32-bit column limit.
    discount_value: z.int().min(1).max(2_147_483_647),
    max_redemptions: z.int().min(1).max(1_000_000_000).nullable().optional(),
    ticket_type_ids: z.array(id).max(100).optional(),
    starts_at: utcTimestamp.nullable().optional(),
    ends_at: promoWindowEnd.optional(),
    active: z.boolean().optional(),
  })
  .refine((b) => b.discount_type === "amount" || b.discount_value <= 100, {
    message: "percent discounts are 1 to 100",
    path: ["discount_value"],
  })
  .refine((b) => !b.starts_at || !b.ends_at || Date.parse(b.ends_at) > Date.parse(b.starts_at), {
    message: "ends_at must be after starts_at",
    path: ["ends_at"],
  });

/** R190: only these three; any other field (or none) is 400. */
export const patchPromoBody = z
  .strictObject({
    max_redemptions: z.int().min(1).max(1_000_000_000).nullable().optional(),
    ends_at: promoWindowEnd.optional(),
    active: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { message: "send at least one field" });
