// delta-2: Addendum B. F20 fees/tax (R203–R216), F21 promo codes (R188–R202,
// R244, R245), F22 reserved seats (R217–R230), F23 transfers (R231–R243).
// Black box, written from SPEC.md and spec/delta-2.md.
import { describe, expect, it } from "vitest";
import { api, expectError, get, patch, post } from "./lib/client";
import { byStatus, race } from "./lib/race";
import {
  addMember,
  addTeamMember,
  buy,
  EVENT_BODY,
  expectStatus,
  idemKey,
  listAll,
  newEvent,
  newOrg,
  newTeam,
  newTicketType,
  newUser,
  newWebhook,
  orgWithRoles,
  pay,
  publish,
  refund,
  sleep,
  startReceiver,
} from "./fixtures";

// ------------------------------------------------------------------ helpers

/** POST an order with any body (promo_code, seated lines). */
function order(eventId: string, token: string, body: Record<string, unknown>, key: string = idemKey()) {
  return api("POST", `/api/events/${eventId}/orders`, { body, token, headers: { "Idempotency-Key": key } });
}

/** A published event with one ticket type; `tax` is the event's tax_rate_bps. */
async function shop(tt: Record<string, unknown> = {}, tax?: number) {
  const roles = await orgWithRoles();
  const ev = await newEvent(roles.org.id, roles.owner.token, tax === undefined ? {} : { tax_rate_bps: tax });
  const ticketType = await newTicketType(roles.org.id, ev.id, roles.owner.token, tt);
  await publish(roles.org.id, ev.id, roles.owner.token);
  return { ...roles, event: ev, tt: ticketType };
}

/** A published event with a seated ticket type. */
async function seatedShop(seats: string[], tt: Record<string, unknown> = {}) {
  const roles = await orgWithRoles();
  const ev = await newEvent(roles.org.id, roles.owner.token);
  const res = await post(
    `/api/orgs/${roles.org.id}/events/${ev.id}/ticket-types`,
    { name: "Seated", price_cents: 1000, seats, ...tt },
    roles.owner.token,
  );
  expectStatus(res, 201);
  await publish(roles.org.id, ev.id, roles.owner.token);
  return { ...roles, event: ev, tt: res.body.ticket_type };
}

const promoPath = (orgId: string, eventId: string) => `/api/orgs/${orgId}/events/${eventId}/promo-codes`;
const seatsPath = (eventId: string, ttId: string) => `/api/events/${eventId}/ticket-types/${ttId}/seats`;
const checkIn = (orgId: string, eventId: string, code: string, token: string) =>
  post(`/api/orgs/${orgId}/events/${eventId}/check-in`, { code }, token);
const transfer = (ticketId: string, toEmail: unknown, token: string) =>
  post(`/api/tickets/${ticketId}/transfer`, { to_email: toEmail }, token);

async function newPromo(orgId: string, eventId: string, token: string, body: Record<string, unknown> = {}) {
  const res = await post(
    promoPath(orgId, eventId),
    { code: `P${Math.random().toString(36).slice(2, 9)}`, discount_type: "percent", discount_value: 10, ...body },
    token,
  );
  expectStatus(res, 201);
  return res.body.promo_code;
}

async function promoById(orgId: string, eventId: string, token: string, id: string) {
  const all = await listAll(promoPath(orgId, eventId), token);
  return all.find((p: any) => p.id === id);
}

async function seatMap(eventId: string, ttId: string): Promise<Record<string, string>> {
  const items = await listAll(seatsPath(eventId, ttId));
  return Object.fromEntries(items.map((s: any) => [s.label, s.status]));
}

async function poll(pred: () => Promise<boolean>, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pred()) return true;
    await sleep(250);
  }
  return false;
}

// ------------------------------------------------------------------ F20

describe("F20 fees and tax", () => {
  // delta-2: R203 R204 R210 new fields, defaults, limits, public visibility.
  it("R203 R204 R210: fee_cents and tax_rate_bps default to 0, are bounded, and are public", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expect(ev.tax_rate_bps).toBe(0);
    const tt = await newTicketType(org.id, ev.id, owner.token);
    expect(tt.fee_cents).toBe(0);
    const ttPath = `/api/orgs/${org.id}/events/${ev.id}/ticket-types`;
    for (const fee of [-1, 100_000_001, 1.5, "10"]) {
      expectError(await post(ttPath, { name: "X", price_cents: 100, quantity: 1, fee_cents: fee }, owner.token), 400, "validation_error");
    }
    for (const bps of [-1, 2501, 1.5]) {
      expectError(await post(`/api/orgs/${org.id}/events`, { ...EVENT_BODY, tax_rate_bps: bps }, owner.token), 400, "validation_error");
    }
    expectStatus(await patch(`/api/orgs/${org.id}/events/${ev.id}`, { tax_rate_bps: 2500 }, owner.token), 200);
    expectStatus(await patch(`${ttPath}/${tt.id}`, { fee_cents: 100_000_000 }, owner.token), 200);
    await publish(org.id, ev.id, owner.token);
    const pub = await get(`/api/events/${ev.id}`);
    expect(pub.body.event.tax_rate_bps).toBe(2500);
    expect(pub.body.ticket_types[0].fee_cents).toBe(100_000_000);
  });

  // delta-2: R205 R207 per-ticket snapshot and order breakdown.
  it("R205 R207: orders return subtotal, discount, fees, tax and total; tickets store price_paid, fee and tax", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 300 }, 1300);
    const buyer = await newUser();
    const res = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 2 }] });
    expectStatus(res, 201);
    const o = res.body.order;
    // tax per ticket: (1000 + 300) × 1300 / 10000 = 169
    expect(o.subtotal_cents).toBe(2000);
    expect(o.discount_cents).toBe(0);
    expect(o.fees_cents).toBe(600);
    expect(o.tax_cents).toBe(338);
    expect(o.total_cents).toBe(2938);
    const paid = await pay(o.id, buyer.token);
    expectStatus(paid, 200);
    for (const t of paid.body.tickets) {
      expect(t.price_paid_cents).toBe(1000);
      expect(t.fee_cents).toBe(300);
      expect(t.tax_cents).toBe(169);
    }
  });

  // delta-2: R205 halves round up, in integer cents.
  it("R205: tax rounds to the nearest cent with halves rounded up", async () => {
    // (25 + 0) × 1000 / 10000 = 2.5 → 3; (24 + 0) × 1000 / 10000 = 2.4 → 2
    const s = await shop({ price_cents: 25 }, 1000);
    const tt24 = await newTicketType(s.org.id, s.event.id, s.owner.token, { price_cents: 24 });
    const buyer = await newUser();
    const res = await order(s.event.id, buyer.token, {
      items: [
        { ticket_type_id: s.tt.id, quantity: 1 },
        { ticket_type_id: tt24.id, quantity: 1 },
      ],
    });
    expectStatus(res, 201);
    expect(res.body.order.tax_cents).toBe(5);
    expect(res.body.order.total_cents).toBe(54);
  });

  // delta-2: R208 a fee alone makes an order not free.
  it("R208: a price-0 ticket with a fee is not free: the order is pending", async () => {
    const s = await shop({ price_cents: 0, fee_cents: 150 });
    const buyer = await newUser();
    const res = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }] });
    expectStatus(res, 201);
    expect(res.body.order.status).toBe("pending");
    expect(res.body.order.total_cents).toBe(150);
  });

  // delta-2: R209 later price, fee or tax changes never touch existing orders.
  it("R209: changing price, fee or tax rate doesn't change an existing order", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 100 }, 1000);
    const buyer = await newUser();
    const res = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }] });
    expectStatus(res, 201);
    const before = res.body.order;
    expectStatus(await patch(`/api/orgs/${s.org.id}/events/${s.event.id}/ticket-types/${s.tt.id}`, { price_cents: 5000, fee_cents: 900 }, s.owner.token), 200);
    expectStatus(await patch(`/api/orgs/${s.org.id}/events/${s.event.id}`, { tax_rate_bps: 2500 }, s.owner.token), 200);
    const paid = await pay(before.id, buyer.token);
    expectStatus(paid, 200);
    expect(paid.body.order.total_cents).toBe(before.total_cents);
    expect(paid.body.tickets[0].price_paid_cents).toBe(1000);
    expect(paid.body.tickets[0].fee_cents).toBe(100);
    expect(paid.body.tickets[0].tax_cents).toBe(110);
  });

  // delta-2: R212 R214 R215 R216 refunds exclude fees; ledger summary.
  it("R212 R214 R215 R216: a refund returns price_paid + tax, never the fee; the ledger summary adds fees and tax", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 300 }, 1300);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    expect(paid.order.total_cents).toBe(2938);
    const r = await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token);
    expectStatus(r, 201);
    expect(r.body.refund.amount_cents).toBe(1169);
    const view = await get(`/api/orders/${paid.order.id}`, buyer.token);
    const voided = view.body.tickets.find((t: any) => t.id === paid.tickets[0].id);
    expect(voided.status).toBe("void");
    expect(voided.refunded_cents).toBe(1169);
    const ledger = await get(`/api/orgs/${s.org.id}/ledger`, s.owner.token);
    expectStatus(ledger, 200);
    expect(ledger.body.items.find((e: any) => e.type === "payment").amount_cents).toBe(2938);
    expect(ledger.body.summary).toMatchObject({
      gross_cents: 2938,
      refunded_cents: 1169,
      net_cents: 1769,
      fees_cents: 600,
      tax_cents: 169,
    });
  });

  // delta-2: R213 event cancellation refunds fees too (needs the F12 cascade).
  it("R213 R70: cancelling an event refunds price_paid + fee + tax per ticket", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 300 }, 1300);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    expectStatus(await post(`/api/orgs/${s.org.id}/events/${s.event.id}/cancel`, undefined, s.owner.token), 200);
    const view = await get(`/api/orders/${paid.order.id}`, buyer.token);
    for (const t of view.body.tickets) expect(t.refunded_cents).toBe(1469);
    const ledger = await get(`/api/orgs/${s.org.id}/ledger`, s.owner.token);
    expect(ledger.body.summary).toMatchObject({ gross_cents: 2938, refunded_cents: 2938, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });
});

// ------------------------------------------------------------------ F21

describe("F21 promo codes", () => {
  // delta-2: R188 R191 R192 R193 R194 create, field rules, casing, uniqueness.
  it("R188 R191 R192 R193 R194 R245: create returns the code in upper case with every field; bad fields are 400; duplicates 409 promo_code_taken", async () => {
    const s = await shop();
    const path = promoPath(s.org.id, s.event.id);
    const res = await post(path, { code: "summer-25", discount_type: "percent", discount_value: 25 }, s.staff.token);
    expectStatus(res, 201);
    const p = res.body.promo_code;
    expect(p).toMatchObject({ code: "SUMMER-25", discount_type: "percent", discount_value: 25, max_redemptions: null, active: true, redemptions: 0 });
    expect(typeof p.id).toBe("string");
    expect(typeof p.created_at).toBe("string");
    const other = await shop();
    const bad: Record<string, unknown>[] = [
      { code: "abc" },
      { code: "x".repeat(33) },
      { code: "has space" },
      { code: "under_score" },
      { discount_type: "free" },
      { discount_type: "percent", discount_value: 101 },
      { discount_type: "percent", discount_value: 0 },
      { discount_type: "amount", discount_value: 0 },
      { discount_value: 1.5 },
      { max_redemptions: 0 },
      { ticket_type_ids: [other.tt.id] },
      { starts_at: "2027-01-02T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" },
      { surprise: true },
    ];
    for (const b of bad) {
      expectError(await post(path, { code: "VALID-1", discount_type: "amount", discount_value: 100, ...b }, s.owner.token), 400, "validation_error");
    }
    expectError(await post(path, { code: "SUMMER-25", discount_type: "amount", discount_value: 1 }, s.owner.token), 409, "promo_code_taken");
    expectError(await post(path, { code: "Summer-25", discount_type: "amount", discount_value: 1 }, s.owner.token), 409, "promo_code_taken");
    // Unique within the event only.
    expectStatus(await post(promoPath(other.org.id, other.event.id), { code: "SUMMER-25", discount_type: "amount", discount_value: 1 }, other.owner.token), 201);
  });

  // delta-2: R189 R190 list and the three editable fields.
  it("R189 R190: list promo codes; PATCH changes only max_redemptions, ends_at and active", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token);
    const list = await listAll(promoPath(s.org.id, s.event.id), s.staff.token);
    expect(list.map((x: any) => x.id)).toEqual([p.id]);
    const one = `${promoPath(s.org.id, s.event.id)}/${p.id}`;
    const ok = await patch(one, { max_redemptions: 7, ends_at: "2027-05-01T00:00:00Z", active: false }, s.staff.token);
    expectStatus(ok, 200);
    expect(ok.body.promo_code).toMatchObject({ max_redemptions: 7, active: false });
    for (const b of [{ code: "NEWCODE" }, { discount_value: 5 }, { discount_type: "amount" }, { starts_at: "2027-01-01T00:00:00Z" }, { ticket_type_ids: [] }, {}]) {
      expectError(await patch(one, b, s.owner.token), 400, "validation_error");
    }
    expectError(await patch(`${promoPath(s.org.id, s.event.id)}/00000000-0000-4000-8000-000000000000`, { active: true }, s.owner.token), 404, "not_found");
    expectError(await get(promoPath(s.org.id, s.event.id), s.outsider.token), 404, "not_found");
  });

  // delta-2: R195 lowering the cap below the current count.
  it("R195: lowering max_redemptions below redemptions returns 409 max_redemptions_below_used", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { max_redemptions: 5 });
    for (let i = 0; i < 2; i++) {
      const u = await newUser();
      expectStatus(await order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code }), 201);
    }
    const one = `${promoPath(s.org.id, s.event.id)}/${p.id}`;
    expectError(await patch(one, { max_redemptions: 1 }, s.owner.token), 409, "max_redemptions_below_used");
    expectStatus(await patch(one, { max_redemptions: 2 }, s.owner.token), 200);
  });

  // delta-2: R196 four invalid cases, one code, one message.
  it("R196 R245: unknown, inactive, out-of-window and non-applicable codes all return 400 invalid_promo_code with the same message", async () => {
    const s = await shop();
    const other = await newTicketType(s.org.id, s.event.id, s.owner.token);
    const inactive = await newPromo(s.org.id, s.event.id, s.owner.token, { active: false });
    const future = await newPromo(s.org.id, s.event.id, s.owner.token, { starts_at: "2027-01-01T00:00:00Z" });
    const past = await newPromo(s.org.id, s.event.id, s.owner.token, { ends_at: "2020-01-01T00:00:00Z" });
    const narrow = await newPromo(s.org.id, s.event.id, s.owner.token, { ticket_type_ids: [other.id] });
    const buyer = await newUser();
    const messages = new Set<string>();
    for (const code of ["NOPE-NOPE", inactive.code, future.code, past.code, narrow.code]) {
      const res = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: code });
      expectError(res, 400, "invalid_promo_code");
      messages.add(res.body.error.message);
    }
    expect(messages.size).toBe(1);
    // Matched ignoring case.
    const good = await newPromo(s.org.id, s.event.id, s.owner.token);
    expectStatus(await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: good.code.toLowerCase() }), 201);
  });

  // delta-2: R206 discount maths; fees never discounted; eligible types only.
  it("R206: percent discounts floor per ticket, amount discounts cap at the price, only eligible types, never fees", async () => {
    const s = await shop({ price_cents: 999, fee_cents: 50 });
    const other = await newTicketType(s.org.id, s.event.id, s.owner.token, { price_cents: 400 });
    const pct = await newPromo(s.org.id, s.event.id, s.owner.token, { discount_type: "percent", discount_value: 10, ticket_type_ids: [s.tt.id] });
    const amt = await newPromo(s.org.id, s.event.id, s.owner.token, { discount_type: "amount", discount_value: 5000 });
    const buyer = await newUser();
    const a = await order(s.event.id, buyer.token, {
      items: [
        { ticket_type_id: s.tt.id, quantity: 2 },
        { ticket_type_id: other.id, quantity: 1 },
      ],
      promo_code: pct.code,
    });
    expectStatus(a, 201);
    // floor(999 × 10 / 100) = 99 per eligible ticket; `other` not discounted.
    expect(a.body.order).toMatchObject({ subtotal_cents: 2398, discount_cents: 198, fees_cents: 100, total_cents: 2300 });
    const b = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: other.id, quantity: 1 }], promo_code: amt.code });
    expectStatus(b, 201);
    // min(5000, 400) = 400: price 0, no fee → free → paid at once.
    expect(b.body.order).toMatchObject({ discount_cents: 400, total_cents: 0, status: "paid" });
    expect(b.body.tickets[0].price_paid_cents).toBe(0);
  });

  // delta-2: R197 a code at its cap.
  it("R197 R245: a code that reached max_redemptions returns 409 promo_code_exhausted", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { max_redemptions: 1 });
    const a = await newUser();
    const b = await newUser();
    expectStatus(await order(s.event.id, a.token, { items: [{ ticket_type_id: s.tt.id, quantity: 3 }], promo_code: p.code }), 201);
    expectError(await order(s.event.id, b.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code }), 409, "promo_code_exhausted");
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(1);
  });

  // delta-2: R198 R199 once per user; released on unpaid cancel, never on refund.
  it("R198 R199 R245: one redemption per user; cancelling an unpaid order releases it; refunds never do", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token);
    const u = await newUser();
    const line = { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code };
    const first = await order(s.event.id, u.token, line);
    expectStatus(first, 201);
    expectError(await order(s.event.id, u.token, line), 409, "promo_code_already_used");
    expectStatus(await post(`/api/orders/${first.body.order.id}/cancel`, undefined, u.token), 200);
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(0);
    const second = await order(s.event.id, u.token, line);
    expectStatus(second, 201);
    const paid = await pay(second.body.order.id, u.token);
    expectStatus(paid, 200);
    expectStatus(await refund(s.org.id, second.body.order.id, [paid.body.tickets[0].id], s.owner.token), 201);
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(1);
    expectError(await order(s.event.id, u.token, line), 409, "promo_code_already_used");
  });

  // delta-2: R199 expiry releases the redemption.
  it("R199: an order that expires unpaid releases its redemption", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { max_redemptions: 1 });
    const u = await newUser();
    const line = { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code };
    expectStatus(await order(s.event.id, u.token, line), 201);
    const released = await poll(async () => (await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions === 0);
    expect(released).toBe(true);
    const other = await newUser();
    expectStatus(await order(s.event.id, other.token, line), 201);
  }, 30_000);

  // delta-2: R200 the cap and one-per-user under concurrency.
  it("R200: 20 users at once against max_redemptions 5 → exactly 5 orders; redemptions = 5", async () => {
    const s = await shop({ quantity: 1000 });
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { max_redemptions: 5 });
    const users = await Promise.all(Array.from({ length: 20 }, () => newUser()));
    const res = await race(20, (i) => order(s.event.id, users[i]!.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code }));
    expect(byStatus(res)).toEqual({ 201: 5, 409: 15 });
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("promo_code_exhausted");
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(5);
  });

  // delta-2: R200 one user, many keys, same code at once.
  it("R200: one user sending 10 orders with the same code at once gets exactly one", async () => {
    const s = await shop({ quantity: 1000 });
    const p = await newPromo(s.org.id, s.event.id, s.owner.token);
    const u = await newUser();
    const res = await race(10, () => order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code }));
    expect(byStatus(res)).toEqual({ 201: 1, 409: 9 });
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("promo_code_already_used");
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(1);
  });

  // delta-2: R201 promo code in the idempotency fingerprint.
  it("R201: the code is part of the idempotency body; a replay doesn't redeem again", async () => {
    const s = await shop();
    const a = await newPromo(s.org.id, s.event.id, s.owner.token);
    const b = await newPromo(s.org.id, s.event.id, s.owner.token);
    const u = await newUser();
    const items = [{ ticket_type_id: s.tt.id, quantity: 1 }];
    const key = idemKey();
    const first = await order(s.event.id, u.token, { items, promo_code: a.code }, key);
    expectStatus(first, 201);
    const again = await order(s.event.id, u.token, { items, promo_code: a.code }, key);
    expectStatus(again, 201);
    expect(again.body.order.id).toBe(first.body.order.id);
    expect((await promoById(s.org.id, s.event.id, s.owner.token, a.id)).redemptions).toBe(1);
    expectError(await order(s.event.id, u.token, { items, promo_code: b.code }, key), 409, "idempotency_conflict");
    expectError(await order(s.event.id, u.token, { items }, key), 409, "idempotency_conflict");
    const k2 = idemKey();
    expectStatus(await order(s.event.id, u.token, { items }, k2), 201);
    expectError(await order(s.event.id, u.token, { items, promo_code: b.code }, k2), 409, "idempotency_conflict");
  });

  // delta-2: R244 team rules on the promo routes.
  it("R244: staff in teams get 404 on promo routes of events they don't cover", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    const member = await newUser();
    await addMember(org.id, owner.token, member.email, "staff");
    const music = await newTeam(org.id, owner.token, null, "Music");
    const sports = await newTeam(org.id, owner.token, null, "Sports");
    await addTeamMember(org.id, music.id, owner.token, member.user.id, "member");
    const hidden = await newEvent(org.id, owner.token, { team_id: sports.id });
    const mine = await newEvent(org.id, owner.token, { team_id: music.id });
    const body = { code: "TEAM-1", discount_type: "amount", discount_value: 100 };
    expectError(await post(promoPath(org.id, hidden.id), body, member.token), 404, "not_found");
    expectError(await get(promoPath(org.id, hidden.id), member.token), 404, "not_found");
    const p = await newPromo(org.id, hidden.id, owner.token);
    expectError(await patch(`${promoPath(org.id, hidden.id)}/${p.id}`, { active: false }, member.token), 404, "not_found");
    expectStatus(await post(promoPath(org.id, mine.id), body, member.token), 201);
  });

  // delta-2: R202 a promotion from the waitlist never uses a code (F21 spec-reviewer gap).
  it("R202 R199: a waitlist promotion is priced without a code and doesn't redeem", async () => {
    const s = await shop({ price_cents: 1000, quantity: 1 });
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { discount_type: "percent", discount_value: 50 });
    const holder = await newUser();
    const held = await order(s.event.id, holder.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code });
    expectStatus(held, 201);
    expect(held.body.order).toMatchObject({ promo_code: p.code, discount_cents: 500 });
    const waiter = await newUser();
    expectStatus(await post(`/api/events/${s.event.id}/ticket-types/${s.tt.id}/waitlist`, undefined, waiter.token), 201);
    expectStatus(await post(`/api/orders/${held.body.order.id}/cancel`, undefined, holder.token), 200);
    let promoted: any;
    await poll(async () => {
      promoted = (await get("/api/me/orders", waiter.token)).body.items?.[0];
      return promoted !== undefined;
    }, 5000);
    expect(promoted).toMatchObject({ status: "pending", promo_code: null, discount_cents: 0, total_cents: 1000 });
    expect((await promoById(s.org.id, s.event.id, s.owner.token, p.id)).redemptions).toBe(0);
  });

  // delta-2: R188 R190 promo create and PATCH on a cancelled event (F21 spec-reviewer gap).
  it("R188 R190 R54: promo create and PATCH on a cancelled event return 409 event_cancelled; the list still works", async () => {
    const s = await shop();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token);
    expectStatus(await post(`/api/orgs/${s.org.id}/events/${s.event.id}/cancel`, undefined, s.owner.token), 200);
    const path = promoPath(s.org.id, s.event.id);
    expectError(await post(path, { code: "LATE-1", discount_type: "amount", discount_value: 100 }, s.owner.token), 409, "event_cancelled");
    expectError(await patch(`${path}/${p.id}`, { active: false }, s.owner.token), 409, "event_cancelled");
    expectStatus(await get(path, s.owner.token), 200);
  });

  // delta-2: R205 R206 tax is charged on the discounted price plus the fee (F21 spec-reviewer gap).
  it("R205 R206: tax is computed on the discounted price plus the fee", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 100 }, 1300);
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { discount_type: "percent", discount_value: 25 });
    const buyer = await newUser();
    const res = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 2 }], promo_code: p.code });
    expectStatus(res, 201);
    // Per ticket: 1000 − 250 = 750; tax (750 + 100) × 13% = 110.5 → 111; total 961.
    expect(res.body.order).toMatchObject({ subtotal_cents: 2000, discount_cents: 500, fees_cents: 200, tax_cents: 222, total_cents: 1922 });
    const paid = await pay(res.body.order.id, buyer.token);
    expectStatus(paid, 200);
    expect(paid.body.tickets[0]).toMatchObject({ price_paid_cents: 750, fee_cents: 100, tax_cents: 111 });
  });

  // delta-2: R194 a window that has started and not ended works; PATCH keeps ends_at after starts_at (F21 spec-reviewer gap).
  it("R194 R190: a code works inside its window; PATCH ends_at at or before starts_at is 400", async () => {
    const s = await shop();
    const startsAt = new Date(Date.now() - 60_000).toISOString();
    const p = await newPromo(s.org.id, s.event.id, s.owner.token, { starts_at: startsAt, ends_at: new Date(Date.now() + 3_600_000).toISOString() });
    const buyer = await newUser();
    expectStatus(await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, quantity: 1 }], promo_code: p.code }), 201);
    const one = `${promoPath(s.org.id, s.event.id)}/${p.id}`;
    expectError(await patch(one, { ends_at: startsAt }, s.owner.token), 400, "validation_error");
    expectError(await patch(one, { ends_at: new Date(Date.now() - 120_000).toISOString() }, s.owner.token), 400, "validation_error");
    expectStatus(await patch(one, { ends_at: null }, s.owner.token), 200);
  });
});

// ------------------------------------------------------------------ F22

describe("F22 reserved seats", () => {
  // delta-2: R217 R218 R219 R221 seated ticket type create rules.
  it("R217 R218 R219 R221: seated types take seats instead of quantity; labels are validated; seated and remaining", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const path = `/api/orgs/${org.id}/events/${ev.id}/ticket-types`;
    const res = await post(path, { name: "Floor", price_cents: 1000, seats: ["A1", "a2", "BAL-3"] }, owner.token);
    expectStatus(res, 201);
    expect(res.body.ticket_type).toMatchObject({ seated: true, quantity: 3, remaining: 3 });
    expect((await newTicketType(org.id, ev.id, owner.token)).seated).toBe(false);
    for (const b of [
      { seats: ["A1"], quantity: 1 },
      {},
      { seats: [] },
      { seats: ["A".repeat(11)] },
      { seats: ["A 1"] },
      { seats: ["A_1"] },
      { seats: ["A1", "a1"] },
      { seats: Array.from({ length: 5001 }, (_, i) => `S${i}`) },
    ]) {
      expectError(await post(path, { name: "Bad", price_cents: 1000, ...b }, owner.token), 400, "validation_error");
    }
    await publish(org.id, ev.id, owner.token);
    const map = await listAll(seatsPath(ev.id, res.body.ticket_type.id));
    expect(map.map((x: any) => x.label)).toEqual(["A1", "a2", "BAL-3"]);
  });

  // delta-2: R220 seats are fixed after create.
  it("R220: PATCH with seats or quantity on a seated type returns 400; other fields still change", async () => {
    const s = await seatedShop(["A1", "A2"]);
    const one = `/api/orgs/${s.org.id}/events/${s.event.id}/ticket-types/${s.tt.id}`;
    expectError(await patch(one, { seats: ["A1", "A2", "A3"] }, s.owner.token), 400, "validation_error");
    expectError(await patch(one, { quantity: 5 }, s.owner.token), 400, "validation_error");
    const ok = await patch(one, { fee_cents: 100, price_cents: 2000 }, s.owner.token);
    expectStatus(ok, 200);
    expect(ok.body.ticket_type).toMatchObject({ fee_cents: 100, price_cents: 2000, quantity: 2, seated: true });
  });

  // delta-2: R222 R226 seat map statuses; seat on tickets.
  it("R222 R226: the seat map shows available, held and sold; tickets carry their seat", async () => {
    const s = await seatedShop(["A1", "A2", "A3"]);
    const plain = await newTicketType(s.org.id, s.event.id, s.owner.token);
    const a = await newUser();
    const b = await newUser();
    const held = await order(s.event.id, a.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A1"] }] });
    expectStatus(held, 201);
    const sold = await order(s.event.id, b.token, {
      items: [
        { ticket_type_id: s.tt.id, seats: ["a2"] },
        { ticket_type_id: plain.id, quantity: 1 },
      ],
    });
    expectStatus(sold, 201);
    const paid = await pay(sold.body.order.id, b.token);
    expectStatus(paid, 200);
    expect(await seatMap(s.event.id, s.tt.id)).toEqual({ A1: "held", A2: "sold", A3: "available" });
    const seats = paid.body.tickets.map((t: any) => t.seat).sort((x: any, y: any) => String(x).localeCompare(String(y)));
    expect(seats).toEqual(["A2", null]);
    const pub = await get(`/api/events/${s.event.id}`);
    expect(pub.body.ticket_types.find((t: any) => t.id === s.tt.id).remaining).toBe(1);
    // Unpublished event or a type from another event → 404.
    const draft = await newEvent(s.org.id, s.owner.token);
    expectError(await get(seatsPath(draft.id, s.tt.id)), 404, "not_found");
  });

  // delta-2: R223 R224 seated line validation and max_per_order.
  it("R223 R224: wrong line shapes, unknown or repeated seats are 400; max_per_order counts seats", async () => {
    const s = await seatedShop(["A1", "A2", "A3"], { max_per_order: 2 });
    const plain = await newTicketType(s.org.id, s.event.id, s.owner.token);
    const u = await newUser();
    const bad = [
      [{ ticket_type_id: s.tt.id, quantity: 1 }],
      [{ ticket_type_id: plain.id, seats: ["A1"] }],
      [{ ticket_type_id: s.tt.id, seats: ["Z9"] }],
      [{ ticket_type_id: s.tt.id, seats: ["A1", "a1"] }],
      [
        { ticket_type_id: s.tt.id, seats: ["A1"] },
        { ticket_type_id: s.tt.id, seats: ["A1"] },
      ],
      [{ ticket_type_id: s.tt.id, seats: ["A1"], quantity: 1 }],
      [{ ticket_type_id: s.tt.id, seats: [] }],
    ];
    for (const items of bad) expectError(await order(s.event.id, u.token, { items }), 400, "validation_error");
    expectError(await order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A1", "A2", "A3"] }] }), 400, "max_per_order_exceeded");
    expect(await seatMap(s.event.id, s.tt.id)).toEqual({ A1: "available", A2: "available", A3: "available" });
  });

  // delta-2: R224 one unavailable seat → nothing held.
  it("R224 R245: if any seat is taken, the order gets 409 seat_unavailable and holds nothing", async () => {
    const s = await seatedShop(["A1", "A2", "A3"]);
    const plain = await newTicketType(s.org.id, s.event.id, s.owner.token, { quantity: 5 });
    const a = await newUser();
    const b = await newUser();
    expectStatus(await order(s.event.id, a.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A2"] }] }), 201);
    const res = await order(s.event.id, b.token, {
      items: [
        { ticket_type_id: s.tt.id, seats: ["A1", "A2"] },
        { ticket_type_id: plain.id, quantity: 2 },
      ],
    });
    expectError(res, 409, "seat_unavailable");
    expect(await seatMap(s.event.id, s.tt.id)).toEqual({ A1: "available", A2: "held", A3: "available" });
    const pub = await get(`/api/events/${s.event.id}`);
    expect(pub.body.ticket_types.find((t: any) => t.id === plain.id).remaining).toBe(5);
  });

  // delta-2: R225 seat order in the idempotency body.
  it("R225: the same key with the seats in another order replays the original order", async () => {
    const s = await seatedShop(["A1", "A2", "A3"]);
    const u = await newUser();
    const key = idemKey();
    const first = await order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A1", "A2"] }] }, key);
    expectStatus(first, 201);
    const again = await order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A2", "a1"] }] }, key);
    expectStatus(again, 201);
    expect(again.body.order.id).toBe(first.body.order.id);
    expectError(await order(s.event.id, u.token, { items: [{ ticket_type_id: s.tt.id, seats: ["A3"] }] }, key), 409, "idempotency_conflict");
  });

  // delta-2: R227 overlapping seat orders at the same moment.
  it("R227: overlapping seat orders at once: each seat goes to at most one order, every response is 201 or 409", async () => {
    const labels = Array.from({ length: 11 }, (_, i) => `R${i}`);
    const s = await seatedShop(labels);
    const users = await Promise.all(Array.from({ length: 10 }, () => newUser()));
    // User i wants seats i and i+1: neighbours overlap.
    const res = await race(10, (i) =>
      order(s.event.id, users[i]!.token, { items: [{ ticket_type_id: s.tt.id, seats: [labels[i + 1], labels[i]] }] }),
    );
    for (const r of res) expect([201, 409]).toContain(r.status);
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.error.code).toBe("seat_unavailable");
    const won = res.filter((r) => r.status === 201).map((r) => r.body.order.items[0].seats.map((x: string) => x.toUpperCase()));
    const taken = won.flat();
    expect(new Set(taken).size).toBe(taken.length);
    expect(won.length).toBeGreaterThan(0);
    const map = await seatMap(s.event.id, s.tt.id);
    expect(Object.values(map).filter((v) => v === "held")).toHaveLength(taken.length);
    for (const l of taken) expect(map[l]).toBe("held");
  });

  // delta-2: R227 many buyers, one seat.
  it("R227: 20 buyers for the same seat at once → exactly one gets it", async () => {
    const s = await seatedShop(["X1", "X2"]);
    const users = await Promise.all(Array.from({ length: 20 }, () => newUser()));
    const res = await race(20, (i) => order(s.event.id, users[i]!.token, { items: [{ ticket_type_id: s.tt.id, seats: ["X1"] }] }));
    expect(byStatus(res)).toEqual({ 201: 1, 409: 19 });
    expect(await seatMap(s.event.id, s.tt.id)).toEqual({ X1: "held", X2: "available" });
  });

  // delta-2: R222 R224 an expired hold frees the seat.
  it("R222 R224: a seat held by an expired order is available again", async () => {
    const s = await seatedShop(["E1"]);
    const a = await newUser();
    expectStatus(await order(s.event.id, a.token, { items: [{ ticket_type_id: s.tt.id, seats: ["E1"] }] }), 201);
    const freed = await poll(async () => (await seatMap(s.event.id, s.tt.id)).E1 === "available");
    expect(freed).toBe(true);
    const b = await newUser();
    expectStatus(await order(s.event.id, b.token, { items: [{ ticket_type_id: s.tt.id, seats: ["E1"] }] }), 201);
  }, 30_000);
});

// ------------------------------------------------------------------ F23

describe("F23 ticket transfers", () => {
  // delta-2: R231 R232 R237 R239 the happy path.
  it("R231 R232 R237 R239: the holder transfers a ticket; the recipient sees it with a new code; the old holder gets 404", async () => {
    const s = await shop({ price_cents: 1000, fee_cents: 100 }, 1000);
    const buyer = await newUser();
    const friend = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    const own = await get(`/api/tickets/${t.id}`, buyer.token);
    expectStatus(own, 200);
    expect(own.body.ticket.code).toBe(t.code);
    const res = await transfer(t.id, friend.email.toUpperCase(), buyer.token);
    expectStatus(res, 200);
    expect(res.body.ticket).toMatchObject({ id: t.id, order_id: t.order_id, transfer_count: 1, status: "valid" });
    expect(res.body.ticket.holder_email.toLowerCase()).toBe(friend.email.toLowerCase());
    const mine = await get(`/api/tickets/${t.id}`, friend.token);
    expectStatus(mine, 200);
    expect(mine.body.ticket.code).toBeTruthy();
    expect(mine.body.ticket.code).not.toBe(t.code);
    expect(mine.body.ticket).toMatchObject({ price_paid_cents: 1000, fee_cents: 100, tax_cents: 110, seat: null });
    expectError(await get(`/api/tickets/${t.id}`, buyer.token), 404, "not_found");
    expectError(await transfer(t.id, buyer.email, buyer.token), 404, "not_found");
    expect((await listAll("/api/me/tickets", friend.token)).map((x: any) => x.id)).toContain(t.id);
    expect((await listAll("/api/me/tickets", buyer.token)).map((x: any) => x.id)).not.toContain(t.id);
    const stranger = await newUser();
    expectError(await get(`/api/tickets/${t.id}`, stranger.token), 404, "not_found");
    expectError(await get("/api/tickets/00000000-0000-4000-8000-000000000000", friend.token), 404, "not_found");
  });

  // delta-2: R235 to_email rules; recipients without an account.
  it("R235: to_email must be a valid email other than the holder's; the recipient needs no account (holder_name null)", async () => {
    const s = await shop();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    for (const bad of ["not-an-email", "", 42, null, buyer.email, buyer.email.toUpperCase()]) {
      expectError(await transfer(t.id, bad, buyer.token), 400, "validation_error");
    }
    const ghost = `ghost_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@example.com`;
    const res = await transfer(t.id, ghost, buyer.token);
    expectStatus(res, 200);
    expect(res.body.ticket.holder_email.toLowerCase()).toBe(ghost);
    expect(res.body.ticket.holder_name).toBeNull();
    // The ghost registers later and finds the ticket.
    const later = await newUser({ email: ghost });
    expectStatus(await get(`/api/tickets/${t.id}`, later.token), 200);
  });

  // delta-2: R233 only valid tickets move.
  it("R233: a checked-in ticket gets 409 ticket_checked_in; a void one 409 ticket_void", async () => {
    const s = await shop();
    const buyer = await newUser();
    const friend = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const [a, b] = paid.tickets;
    expectStatus(await checkIn(s.org.id, s.event.id, a.code, s.staff.token), 200);
    expectError(await transfer(a.id, friend.email, buyer.token), 409, "ticket_checked_in");
    expectStatus(await refund(s.org.id, paid.order.id, [b.id], s.owner.token), 201);
    expectError(await transfer(b.id, friend.email, buyer.token), 409, "ticket_void");
  });

  // delta-2: R234 only before the event starts.
  it("R234: once the event has started, transfers return 409 transfer_closed", async () => {
    const s = await shop();
    const buyer = await newUser();
    const friend = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expectStatus(
      await patch(`/api/orgs/${s.org.id}/events/${s.event.id}`, { starts_at_local: "2020-01-01T10:00", ends_at_local: "2020-01-01T12:00" }, s.owner.token),
      200,
    );
    expectError(await transfer(paid.tickets[0].id, friend.email, buyer.token), 409, "transfer_closed");
  });

  // delta-2: R236 at most 3 transfers.
  it("R236 R245: the fourth transfer returns 409 transfer_limit_reached", async () => {
    const s = await shop();
    const users = await Promise.all(Array.from({ length: 5 }, () => newUser()));
    const paid = await buy(s.event.id, s.tt.id, 1, users[0]!.token);
    const id = paid.tickets[0].id;
    for (let i = 0; i < 3; i++) {
      const res = await transfer(id, users[i + 1]!.email, users[i]!.token);
      expectStatus(res, 200);
      expect(res.body.ticket.transfer_count).toBe(i + 1);
    }
    expectError(await transfer(id, users[4]!.email, users[3]!.token), 409, "transfer_limit_reached");
  });

  // delta-2: R238 the old code stops working.
  it("R238: after a transfer the old code checks in as 404 and the new one works", async () => {
    const s = await shop();
    const buyer = await newUser();
    const friend = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    expectStatus(await transfer(t.id, friend.email, buyer.token), 200);
    expectError(await checkIn(s.org.id, s.event.id, t.code, s.staff.token), 404, "not_found");
    const fresh = (await get(`/api/tickets/${t.id}`, friend.token)).body.ticket.code;
    expectStatus(await checkIn(s.org.id, s.event.id, fresh, s.staff.token), 200);
  });

  // delta-2: R241 who sees the code.
  it("R241: the buyer's order view hides the code of a ticket someone else holds; staff still see it", async () => {
    const s = await shop();
    const buyer = await newUser();
    const friend = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const [a, b] = paid.tickets;
    const moved = await transfer(a.id, friend.email, buyer.token);
    expectStatus(moved, 200);
    expect(moved.body.ticket.code).toBeUndefined();
    const view = await get(`/api/orders/${paid.order.id}`, buyer.token);
    expectStatus(view, 200);
    const va = view.body.tickets.find((t: any) => t.id === a.id);
    const vb = view.body.tickets.find((t: any) => t.id === b.id);
    expect(va.code).toBeUndefined();
    expect(va.holder_email.toLowerCase()).toBe(friend.email.toLowerCase());
    expect(vb.code).toBe(b.code);
    const staffView = await get(`/api/orders/${paid.order.id}`, s.staff.token);
    expect(staffView.body.tickets.find((t: any) => t.id === a.id).code).toBeTruthy();
  });

  // delta-2: R242 transfer vs check-in with the old code.
  it("R242: transfer racing check-in with the old code: exactly one wins", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await shop();
      const buyer = await newUser();
      const friend = await newUser();
      const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
      const t = paid.tickets[0];
      const [tr, ci] = await race(2, (i) =>
        i === 0 ? transfer(t.id, friend.email, buyer.token) : checkIn(s.org.id, s.event.id, t.code, s.staff.token),
      );
      if (tr!.status === 200) {
        expectError(ci!, 404, "not_found");
      } else {
        expectStatus(ci!, 200);
        expectError(tr!, 409, "ticket_checked_in");
      }
    }
  });

  // delta-2: R242 R243 transfer vs refund.
  it("R242 R243: transfer racing refund: either void and 409 ticket_void, or transferred and then void for the new holder", async () => {
    for (let round = 0; round < 5; round++) {
      const s = await shop();
      const buyer = await newUser();
      const friend = await newUser();
      const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
      const t = paid.tickets[0];
      const [tr, rf] = await race(2, (i) =>
        i === 0 ? transfer(t.id, friend.email, buyer.token) : refund(s.org.id, paid.order.id, [t.id], s.owner.token),
      );
      expectStatus(rf!, 201);
      if (tr!.status === 200) {
        const now = await get(`/api/tickets/${t.id}`, friend.token);
        expectStatus(now, 200);
        expect(now.body.ticket.status).toBe("void");
      } else {
        expectError(tr!, 409, "ticket_void");
      }
    }
  });

  // delta-2: R242 two transfers of one ticket.
  it("R242: two transfers of the same ticket at once: one 200, the other 404", async () => {
    const s = await shop();
    const buyer = await newUser();
    const x = await newUser();
    const y = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    const res = await race(2, (i) => transfer(t.id, i === 0 ? x.email : y.email, buyer.token));
    expect(byStatus(res)).toEqual({ 200: 1, 404: 1 });
    const winner = res[0]!.status === 200 ? x : y;
    const now = await get(`/api/tickets/${t.id}`, winner.token);
    expect(now.body.ticket.transfer_count).toBe(1);
  });

  // delta-2: R230 R237 a transferred seat stays.
  it("R237 R230: a transferred seated ticket keeps its seat", async () => {
    const s = await seatedShop(["K1"]);
    const buyer = await newUser();
    const friend = await newUser();
    const created = await order(s.event.id, buyer.token, { items: [{ ticket_type_id: s.tt.id, seats: ["k1"] }] });
    expectStatus(created, 201);
    const paid = await pay(created.body.order.id, buyer.token);
    const res = await transfer(paid.body.tickets[0].id, friend.email, buyer.token);
    expectStatus(res, 200);
    expect(res.body.ticket.seat).toBe("K1");
  });

  // delta-2: R240 webhook type accepted and delivered without the code (needs F11).
  it("R240 R144 R146: webhooks subscribe to ticket.transferred; data has the ticket without code, from_email and to_email", async () => {
    const s = await shop();
    const rx = await startReceiver();
    try {
      const hook = await newWebhook(s.org.id, s.owner.token, rx.url, ["ticket.transferred"]);
      expect(hook.webhook.events).toEqual(["ticket.transferred"]);
      const buyer = await newUser();
      const friend = await newUser();
      const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
      expectStatus(await transfer(paid.tickets[0].id, friend.email, buyer.token), 200);
      const got = await rx.waitFor((all) => all.some((r) => r.json?.type === "ticket.transferred"));
      const msg = got.find((r) => r.json?.type === "ticket.transferred")!;
      expect(msg.json.data.ticket.id).toBe(paid.tickets[0].id);
      expect(msg.json.data.ticket.code).toBeUndefined();
      expect(msg.raw).not.toContain(paid.tickets[0].code);
      expect(msg.json.data.from_email.toLowerCase()).toBe(buyer.email.toLowerCase());
      expect(msg.json.data.to_email.toLowerCase()).toBe(friend.email.toLowerCase());
    } finally {
      await rx.close();
    }
  });
});

