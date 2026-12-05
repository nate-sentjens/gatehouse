// F5: ticket types and remaining inventory (R63–R68). Written from SPEC.md only.
import { describe, expect, it } from "vitest";
import { byStatus, race } from "./lib/race";
import { expectError, get, patch, post } from "./lib/client";
import {
  buy,
  createOrder,
  expectIsoZ,
  expectStatus,
  newEvent,
  newOrg,
  newTicketType,
  newUser,
  orgWithRoles,
  publish,
  publishedEvent,
  sameInstant,
  ticketType,
} from "./fixtures";

const ttPath = (orgId: string, eventId: string, ttId = "") =>
  `/api/orgs/${orgId}/events/${eventId}/ticket-types${ttId ? `/${ttId}` : ""}`;

const TT = { name: "General", price_cents: 2500, quantity: 100 };

async function draftEvent() {
  const roles = await orgWithRoles();
  const event = await newEvent(roles.org.id, roles.owner.token);
  return { ...roles, event };
}

describe("F5 ticket types", () => {
  it("R63/R65/R67: create → 201 {ticket_type} with spec fields, max_per_order default 10, remaining = quantity", async () => {
    const { owner, org, event } = await draftEvent();
    const res = await post(ttPath(org.id, event.id), TT, owner.token);
    expectStatus(res, 201);
    const tt = res.body.ticket_type;
    expect(tt.id).toBeTypeOf("string");
    expect(tt.name).toBe("General");
    expect(tt.price_cents).toBe(2500);
    expect(tt.quantity).toBe(100);
    expect(tt.max_per_order).toBe(10);
    expect(tt.remaining).toBe(100);
    expect(tt).toHaveProperty("sales_start");
    expect(tt).toHaveProperty("sales_end");
    expect(tt.sales_start ?? null).toBeNull();
    expect(tt.sales_end ?? null).toBeNull();
  });

  it("R63/R66: sales_start and sales_end are UTC timestamps with Z in responses", async () => {
    const { owner, org, event } = await draftEvent();
    const tt = await newTicketType(org.id, event.id, owner.token, {
      sales_start: "2027-01-01T00:00:00Z",
      sales_end: "2027-05-01T12:00:00-04:00",
    });
    expectIsoZ(tt.sales_start);
    expectIsoZ(tt.sales_end);
    sameInstant(tt.sales_start, "2027-01-01T00:00:00Z");
    sameInstant(tt.sales_end, "2027-05-01T16:00:00Z");
  });

  it("R63/R19: staff can create; outsider and other-org members → 404; no token → 401", async () => {
    const { owner, staff, outsider, org, event } = await draftEvent();
    expectStatus(await post(ttPath(org.id, event.id), TT, staff.token), 201);
    expectError(await post(ttPath(org.id, event.id), TT, outsider.token), 404, "not_found");
    expectError(await post(ttPath(org.id, event.id), TT), 401, "unauthenticated");
    const other = await newUser();
    const otherOrg = await newOrg(other.token);
    expectError(await post(ttPath(otherOrg.id, event.id), TT, other.token), 404, "not_found");
    expect(owner).toBeDefined();
  });

  it("R65: range limits for price_cents, quantity, max_per_order", async () => {
    const { owner, org, event } = await draftEvent();
    const ok = [
      { ...TT, price_cents: 0 },
      { ...TT, price_cents: 100_000_000 },
      { ...TT, quantity: 1 },
      { ...TT, quantity: 1_000_000 },
      { ...TT, max_per_order: 1 },
      { ...TT, max_per_order: 1000 },
    ];
    for (const body of ok) expectStatus(await post(ttPath(org.id, event.id), body, owner.token), 201);
    const bad = [
      { ...TT, price_cents: -1 },
      { ...TT, price_cents: 100_000_001 },
      { ...TT, price_cents: 12.5 },
      { ...TT, price_cents: "2500" },
      { ...TT, quantity: 0 },
      { ...TT, quantity: 1_000_001 },
      { ...TT, max_per_order: 0 },
      { ...TT, max_per_order: 1001 },
    ];
    for (const body of bad) {
      expectError(await post(ttPath(org.id, event.id), body, owner.token), 400, "validation_error");
    }
  });

  it("R63: missing fields, wrong types, unknown fields, bad timestamps → 400 validation_error", async () => {
    const { owner, org, event } = await draftEvent();
    const bad: Record<string, unknown>[] = [
      { price_cents: 100, quantity: 5 },
      { name: "x", quantity: 5 },
      { name: "x", price_cents: 100 },
      { ...TT, name: "" },
      { ...TT, name: "n".repeat(100_000) },
      { ...TT, extra: true },
      { ...TT, sales_start: "not a date" },
      { ...TT, sales_end: 12345 },
    ];
    for (const body of bad) {
      expectError(await post(ttPath(org.id, event.id), body, owner.token), 400, "validation_error");
    }
  });

  it("R64: PATCH changes only the fields sent", async () => {
    const { owner, staff, org, event } = await draftEvent();
    const tt = await newTicketType(org.id, event.id, owner.token, { max_per_order: 4 });
    const res = await patch(ttPath(org.id, event.id, tt.id), { price_cents: 999 }, staff.token);
    expectStatus(res, 200);
    expect(res.body.ticket_type.price_cents).toBe(999);
    expect(res.body.ticket_type.name).toBe(tt.name);
    expect(res.body.ticket_type.quantity).toBe(tt.quantity);
    expect(res.body.ticket_type.max_per_order).toBe(4);
  });

  it("R64: PATCH validation → 400; outsider → 404; unknown ticket type → 404", async () => {
    const { owner, outsider, org, event } = await draftEvent();
    const tt = await newTicketType(org.id, event.id, owner.token);
    expectError(await patch(ttPath(org.id, event.id, tt.id), { quantity: 0 }, owner.token), 400, "validation_error");
    expectError(await patch(ttPath(org.id, event.id, tt.id), { nope: 1 }, owner.token), 400, "validation_error");
    expectError(await patch(ttPath(org.id, event.id, tt.id), { name: "x" }, outsider.token), 404, "not_found");
    expectError(
      await patch(ttPath(org.id, event.id, "00000000-0000-4000-8000-000000000000"), { name: "x" }, owner.token),
      404,
      "not_found",
    );
    // ticket type of another event in the same org
    const ev2 = await newEvent(org.id, owner.token);
    expectError(await patch(ttPath(org.id, ev2.id, tt.id), { name: "x" }, owner.token), 404, "not_found");
  });

  it("R67: remaining = quantity − sold − held by pending orders (public and org views)", async () => {
    const { owner, org, event, tt } = await publishedEvent({ quantity: 10 });
    const buyer = await newUser();
    const pending = await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 3 }]);
    expectStatus(pending, 201);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(7);
    await buy(event.id, tt.id, 2, buyer.token);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(5);
    const orgView = await get(`/api/orgs/${org.id}/events/${event.id}`, owner.token);
    expect(orgView.body.ticket_types.find((t: any) => t.id === tt.id).remaining).toBe(5);
  });

  it("R68: lowering quantity below sold + held → 409 quantity_below_sold; down to exactly sold + held → 200", async () => {
    const { owner, org, event, tt } = await publishedEvent({ quantity: 10 });
    const buyer = await newUser();
    await buy(event.id, tt.id, 3, buyer.token);
    expectStatus(await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 2 }]), 201);
    expectError(await patch(ttPath(org.id, event.id, tt.id), { quantity: 4 }, owner.token), 409, "quantity_below_sold");
    const ok = await patch(ttPath(org.id, event.id, tt.id), { quantity: 5 }, owner.token);
    expectStatus(ok, 200);
    expect(ok.body.ticket_type.remaining).toBe(0);
  });

  it("R68/R82: concurrent quantity PATCHes and orders never oversell", async () => {
    const { owner, org, event, tt } = await publishedEvent({ quantity: 20, max_per_order: 1 });
    const buyers = await Promise.all(Array.from({ length: 20 }, () => newUser()));
    const results = await race(30, (i) =>
      i < 20
        ? createOrder(event.id, buyers[i].token, [{ ticket_type_id: tt.id, quantity: 1 }])
        : patch(ttPath(org.id, event.id, tt.id), { quantity: 10 }, owner.token),
    );
    expect(results.filter((r) => r.status >= 500)).toHaveLength(0);
    const orders = results.slice(0, 20);
    const patches = results.slice(20);
    for (const r of orders) expect([201, 409]).toContain(r.status);
    for (const r of patches) expect([200, 409]).toContain(r.status);
    const placed = orders.filter((r) => r.status === 201).length;
    const final = await ticketType(event.id, tt.id);
    expect(final.remaining).toBeGreaterThanOrEqual(0);
    expect(placed).toBeLessThanOrEqual(final.quantity);
    expect(final.remaining).toBe(final.quantity - placed);
    if (byStatus(patches)[200]) expect(final.quantity).toBe(10);
  });

  it("R66: sales_end in the past → order 409 sales_closed", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const { event, tt } = await publishedEvent({ sales_end: past });
    const buyer = await newUser();
    expectError(await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  it("R66: sales_start in the future → order 409 sales_closed", async () => {
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const { event, tt } = await publishedEvent({ sales_start: future });
    const buyer = await newUser();
    expectError(await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  it("R66: sales always close when the event starts, even without sales_end", async () => {
    const { event, tt } = await publishedEvent(
      {},
      { timezone: "UTC", starts_at_local: "2020-01-01T10:00", ends_at_local: "2030-01-01T10:00" },
    );
    const buyer = await newUser();
    expectError(await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 1 }]), 409, "sales_closed");
  });

  it("R66: without sales_end, sales are open before the event starts", async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const { event, tt } = await publishedEvent({ sales_start: past });
    const buyer = await newUser();
    expectStatus(await createOrder(event.id, buyer.token, [{ ticket_type_id: tt.id, quantity: 1 }]), 201);
  });

  it("R63/R18: ticket types appear in the org event view after publish", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const a = await newTicketType(org.id, ev.id, owner.token, { name: "A" });
    const b = await newTicketType(org.id, ev.id, owner.token, { name: "B" });
    await publish(org.id, ev.id, owner.token);
    const res = await get(`/api/events/${ev.id}`);
    expect(res.body.ticket_types.map((t: any) => t.id)).toEqual([a.id, b.id]);
  });
});
