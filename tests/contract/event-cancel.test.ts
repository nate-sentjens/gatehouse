// F12: event cancellation cascade (R69–R73). Black box, written from SPEC.md.
import { afterEach, describe, expect, it } from "vitest";
import { del, expectError, get, patch, post } from "./lib/client";
import {
  buy,
  createOrder,
  expectStatus,
  newEvent,
  newTicketType,
  newUser,
  newWebhook,
  publishedEvent,
  sleep,
  startReceiver,
} from "./fixtures";

const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});

const cancel = (orgId: string, eventId: string, token?: string) =>
  post(`/api/orgs/${orgId}/events/${eventId}/cancel`, undefined, token);
const waitlistPath = (eventId: string, ttId: string) => `/api/events/${eventId}/ticket-types/${ttId}/waitlist`;

describe("F12 event cancellation", () => {
  it("R69 R70 R71 R72 R53: cancelling voids tickets, refunds paid orders, cancels pending orders, clears the waitlist", async () => {
    const s = await publishedEvent({ price_cents: 2000, quantity: 10 });
    const r = await startReceiver();
    open.push(r);
    await newWebhook(s.org.id, s.owner.token, r.url, ["order.refunded", "event.cancelled"]);

    // Second ticket type with a single unit, held by a pending order so it is sold out.
    const scarce = await newTicketType(s.org.id, s.event.id, s.owner.token, { name: "Scarce", price_cents: 5000, quantity: 1 });

    const alice = await newUser();
    const bob = await newUser();
    const carol = await newUser();
    const dave = await newUser();
    const paidA = await buy(s.event.id, s.tt.id, 2, alice.token); // 4000
    const paidB = await buy(s.event.id, s.tt.id, 1, bob.token); // 2000, checked in below
    const checkedIn = await post(
      `/api/orgs/${s.org.id}/events/${s.event.id}/check-in`,
      { code: paidB.tickets[0].code },
      s.staff.token,
    );
    expectStatus(checkedIn, 200);
    const pending = await createOrder(s.event.id, carol.token, [{ ticket_type_id: scarce.id, quantity: 1 }]);
    expectStatus(pending, 201);
    expect(pending.body.order.status).toBe("pending");
    expectStatus(await post(waitlistPath(s.event.id, scarce.id), undefined, dave.token), 201);

    const res = await cancel(s.org.id, s.event.id, s.owner.token);
    expectStatus(res, 200);
    expect(res.body.event.status).toBe("cancelled");

    // R69: every ticket void, checked-in included.
    const a = await get(`/api/orders/${paidA.order.id}`, alice.token);
    const b = await get(`/api/orders/${paidB.order.id}`, bob.token);
    for (const t of [...a.body.tickets, ...b.body.tickets]) expect(t.status).toBe("void");
    // R70: paid orders refunded.
    expect(a.body.order.status).toBe("refunded");
    expect(b.body.order.status).toBe("refunded");
    // R71: pending order cancelled, waitlist cleared.
    const c = await get(`/api/orders/${pending.body.order.id}`, carol.token);
    expect(c.body.order.status).toBe("cancelled");
    expectError(await get(`${waitlistPath(s.event.id, scarce.id)}/me`, dave.token), 404);

    // R70 R115: ledger refund entries equal the voided paid tickets' prices.
    const ledger = await get(`/api/orgs/${s.org.id}/ledger`, s.owner.token);
    expectStatus(ledger, 200);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(ledger.body.summary).toEqual({ gross_cents: 6000, refunded_cents: 6000, net_cents: 0, fees_cents: 0, tax_cents: 0 });
    const refunds = ledger.body.items.filter((e: any) => e.type === "refund");
    expect(refunds.reduce((sum: number, e: any) => sum + e.amount_cents, 0)).toBe(6000);

    // R70 R72: order.refunded per paid order, then event.cancelled.
    await r.waitFor((all) => all.length >= 3, 10_000);
    await sleep(1000);
    const refunded = r.received.filter((d) => d.json.type === "order.refunded");
    const cancelled = r.received.filter((d) => d.json.type === "event.cancelled");
    expect(new Set(refunded.map((d) => d.json.data.order.id))).toEqual(new Set([paidA.order.id, paidB.order.id]));
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]!.json.data.event.id).toBe(s.event.id);
    for (const d of refunded) {
      expect(new Date(cancelled[0]!.json.created_at).getTime()).toBeGreaterThanOrEqual(
        new Date(d.json.created_at).getTime(),
      );
    }

    // Public routes now 404 (R62); no more orders (R75).
    expectError(await get(`/api/events/${s.event.id}`), 404, "not_found");
    expectError(await createOrder(s.event.id, alice.token, [{ ticket_type_id: s.tt.id, quantity: 1 }]), 404);
  });

  it("R73: a draft event can be cancelled", async () => {
    const s = await publishedEvent();
    const draft = await newEvent(s.org.id, s.owner.token, { title: "Draft only" });
    const res = await cancel(s.org.id, draft.id, s.owner.token);
    expectStatus(res, 200);
    expect(res.body.event.status).toBe("cancelled");
  });

  it("R73: an event that has already started can be cancelled", async () => {
    const s = await publishedEvent({}, { starts_at_local: "2026-01-10T10:00", ends_at_local: "2026-01-10T12:00" });
    const res = await cancel(s.org.id, s.event.id, s.owner.token);
    expectStatus(res, 200);
    expect(res.body.event.status).toBe("cancelled");
  });

  it("R73 R54: cancelling is permanent: re-cancel, publish, edit and ticket-type changes return 409 event_cancelled", async () => {
    const s = await publishedEvent();
    expectStatus(await cancel(s.org.id, s.event.id, s.owner.token), 200);
    const base = `/api/orgs/${s.org.id}/events/${s.event.id}`;
    expectError(await cancel(s.org.id, s.event.id, s.owner.token), 409, "event_cancelled");
    expectError(await post(`${base}/publish`, undefined, s.owner.token), 409, "event_cancelled");
    expectError(await patch(base, { title: "Back again" }, s.owner.token), 409, "event_cancelled");
    expectError(
      await post(`${base}/ticket-types`, { name: "Late", price_cents: 100, quantity: 5 }, s.owner.token),
      409,
      "event_cancelled",
    );
    expectError(await patch(`${base}/ticket-types/${s.tt.id}`, { quantity: 50 }, s.owner.token), 409, "event_cancelled");
    const view = await get(base, s.owner.token);
    expectStatus(view, 200);
    expect(view.body.event.status).toBe("cancelled");
  });

  it("R53 R20: staff gets 403 forbidden and nothing changes; outsiders get 404", async () => {
    const s = await publishedEvent();
    expectError(await cancel(s.org.id, s.event.id, s.staff.token), 403, "forbidden");
    expectError(await cancel(s.org.id, s.event.id, s.outsider.token), 404, "not_found");
    expectError(await cancel(s.org.id, s.event.id), 401, "unauthenticated");
    const view = await get(`/api/events/${s.event.id}`);
    expectStatus(view, 200);
    expect(view.body.event.status).toBe("published");
  });

  it("R28: there is no way to delete an event", async () => {
    const s = await publishedEvent();
    const res = await del(`/api/orgs/${s.org.id}/events/${s.event.id}`, s.owner.token);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expectStatus(await get(`/api/events/${s.event.id}`), 200);
  });

  it("R69 R70: a free (price 0) order is voided on cancel with no refund ledger entry", async () => {
    const s = await publishedEvent({ price_cents: 0 });
    const buyer = await newUser();
    const free = await buy(s.event.id, s.tt.id, 2, buyer.token);
    expectStatus(await cancel(s.org.id, s.event.id, s.owner.token), 200);
    const o = await get(`/api/orders/${free.order.id}`, buyer.token);
    for (const t of o.body.tickets) expect(t.status).toBe("void");
    const ledger = await get(`/api/orgs/${s.org.id}/ledger`, s.owner.token);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(ledger.body.summary).toEqual({ gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });
});
