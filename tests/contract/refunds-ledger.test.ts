// F8: refunds and ledger (R104–R115). Black box, written from SPEC.md.
import { describe, expect, it } from "vitest";
import { byStatus, race } from "./lib/race";
import { api, expectError, get, post } from "./lib/client";
import {
  buy,
  createOrder,
  expectIsoZ,
  expectStatus,
  idemKey,
  newOrg,
  newUser,
  publishedEvent,
  refund,
  ticketType,
} from "./fixtures";

const checkIn = (orgId: string, eventId: string, code: string, token: string) =>
  post(`/api/orgs/${orgId}/events/${eventId}/check-in`, { code }, token);

async function ledger(orgId: string, token: string, query = "") {
  const res = await get(`/api/orgs/${orgId}/ledger${query}`, token);
  expectStatus(res, 200);
  return res.body;
}

describe("F8 refunds", () => {
  it("R104 R106 R107 R108: partial refund returns 201 {refund, order}, voids tickets, restores inventory", async () => {
    const s = await publishedEvent({ price_cents: 1000, quantity: 10 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 3, buyer.token);
    expect((await ticketType(s.event.id, s.tt.id)).remaining).toBe(7);

    const [t0, t1] = paid.tickets;
    const res = await refund(s.org.id, paid.order.id, [t0.id, t1.id], s.owner.token);
    expectStatus(res, 201);
    expect(res.body.refund).toBeTypeOf("object");
    expect(res.body.refund.amount_cents).toBe(2000);
    expect(res.body.order.id).toBe(paid.order.id);
    expect(res.body.order.status).toBe("partially_refunded");

    const order = await get(`/api/orders/${paid.order.id}`, buyer.token);
    expectStatus(order, 200);
    const byId = new Map(order.body.tickets.map((t: any) => [t.id, t.status]));
    expect(byId.get(t0.id)).toBe("void");
    expect(byId.get(t1.id)).toBe("void");
    expect(byId.get(paid.tickets[2].id)).toBe("valid");
    expect((await ticketType(s.event.id, s.tt.id)).remaining).toBe(9);
  });

  it("R108: refunding the remaining tickets makes the order refunded", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 3, buyer.token);
    const ids = paid.tickets.map((t: any) => t.id);
    expectStatus(await refund(s.org.id, paid.order.id, [ids[0]], s.owner.token), 201);
    const res = await refund(s.org.id, paid.order.id, [ids[1], ids[2]], s.owner.token);
    expectStatus(res, 201);
    expect(res.body.refund.amount_cents).toBe(2000);
    expect(res.body.order.status).toBe("refunded");
  });

  it("R106: amount is the sum of the refunded tickets' prices across ticket types", async () => {
    const s = await publishedEvent({ price_cents: 1500 });
    const vip = await post(
      `/api/orgs/${s.org.id}/events/${s.event.id}/ticket-types`,
      { name: "VIP", price_cents: 4000, quantity: 10 },
      s.owner.token,
    );
    expectStatus(vip, 201);
    const buyer = await newUser();
    const created = await createOrder(s.event.id, buyer.token, [
      { ticket_type_id: s.tt.id, quantity: 1 },
      { ticket_type_id: vip.body.ticket_type.id, quantity: 1 },
    ]);
    expectStatus(created, 201);
    const paid = await post(`/api/orders/${created.body.order.id}/pay`, { card_number: "4242424242424242" }, buyer.token);
    expectStatus(paid, 200);
    const ids = paid.body.tickets.map((t: any) => t.id);
    const res = await refund(s.org.id, created.body.order.id, ids, s.owner.token);
    expectStatus(res, 201);
    expect(res.body.refund.amount_cents).toBe(5500);
  });

  it("R105: a pending order cannot be refunded (409 invalid_order_state)", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const created = await createOrder(s.event.id, buyer.token, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    expect(created.body.order.status).toBe("pending");
    // A pending order has no tickets; any id is used.
    const res = await refund(s.org.id, created.body.order.id, ["00000000-0000-4000-8000-000000000000"], s.owner.token);
    expectError(res, 409, "invalid_order_state");
  });

  it("R105: a cancelled order cannot be refunded (409 invalid_order_state)", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const created = await createOrder(s.event.id, buyer.token, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    expectStatus(await post(`/api/orders/${created.body.order.id}/cancel`, undefined, buyer.token), 200);
    const res = await refund(s.org.id, created.body.order.id, ["00000000-0000-4000-8000-000000000000"], s.owner.token);
    expectError(res, 409, "invalid_order_state");
  });

  it("R109: a ticket from another order returns 400 and nothing is refunded", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const buyer = await newUser();
    const a = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const b = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const res = await refund(s.org.id, a.order.id, [a.tickets[0].id, b.tickets[0].id], s.owner.token);
    expectError(res, 400);
    const order = await get(`/api/orders/${a.order.id}`, buyer.token);
    expect(order.body.order.status).toBe("paid");
    expect(order.body.tickets.every((t: any) => t.status === "valid")).toBe(true);
  });

  it("R109: an already-void ticket returns 409 already_refunded and nothing else is refunded", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const [t0, t1] = paid.tickets;
    expectStatus(await refund(s.org.id, paid.order.id, [t0.id], s.owner.token), 201);
    const res = await refund(s.org.id, paid.order.id, [t1.id, t0.id], s.owner.token);
    expectError(res, 409, "already_refunded");
    const order = await get(`/api/orders/${paid.order.id}`, buyer.token);
    expect(order.body.tickets.find((t: any) => t.id === t1.id).status).toBe("valid");
    expect(order.body.order.status).toBe("partially_refunded");
  });

  it("R109: a checked-in ticket returns 409 ticket_checked_in and nothing is refunded", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const [t0, t1] = paid.tickets;
    expectStatus(await checkIn(s.org.id, s.event.id, t0.code, s.staff.token), 200);
    const res = await refund(s.org.id, paid.order.id, [t1.id, t0.id], s.owner.token);
    expectError(res, 409, "ticket_checked_in");
    const order = await get(`/api/orders/${paid.order.id}`, buyer.token);
    expect(order.body.tickets.find((t: any) => t.id === t1.id).status).toBe("valid");
    expect(order.body.order.status).toBe("paid");
  });

  it("R104: ticket_ids missing, empty, or wrong type returns 400", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const path = `/api/orgs/${s.org.id}/orders/${paid.order.id}/refunds`;
    for (const body of [{}, { ticket_ids: [] }, { ticket_ids: "x" }, { ticket_ids: [1] }]) {
      const res = await api("POST", path, { body, token: s.owner.token, headers: { "Idempotency-Key": idemKey() } });
      expectError(res, 400);
    }
  });

  it("R110: same Idempotency-Key and body replays the original refund; one ledger entry", async () => {
    const s = await publishedEvent({ price_cents: 1200 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const key = idemKey();
    const first = await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token, key);
    expectStatus(first, 201);
    const again = await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token, key);
    expectStatus(again, 201);
    expect(again.body.refund.id).toBe(first.body.refund.id);
    const l = await ledger(s.org.id, s.owner.token);
    expect(l.items.filter((e: any) => e.type === "refund")).toHaveLength(1);
    expect(l.summary.refunded_cents).toBe(1200);
  });

  it("R110: same Idempotency-Key with a different body returns 409 idempotency_conflict", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    const key = idemKey();
    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token, key), 201);
    const res = await refund(s.org.id, paid.order.id, [paid.tickets[1].id], s.owner.token, key);
    expectError(res, 409, "idempotency_conflict");
  });

  it("R110: concurrent refunds with the same key refund exactly once", async () => {
    const s = await publishedEvent({ price_cents: 900 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const key = idemKey();
    const res = await race(10, () => refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token, key));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    const ids = new Set(res.filter((r) => r.status === 201).map((r) => r.body.refund.id));
    expect(ids.size).toBe(1);
    const l = await ledger(s.org.id, s.owner.token);
    expect(l.items.filter((e: any) => e.type === "refund")).toHaveLength(1);
    expect(l.summary.refunded_cents).toBe(900);
  });

  it("R109 R110: concurrent refunds of the same ticket with different keys: exactly one succeeds", async () => {
    const s = await publishedEvent({ price_cents: 700 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const res = await race(10, () => refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token));
    const counts = byStatus(res);
    expect(counts[201]).toBe(1);
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    for (const r of res.filter((r) => r.status !== 201)) expectError(r, 409);
    const l = await ledger(s.org.id, s.owner.token);
    expect(l.summary.refunded_cents).toBe(700);
  });

  it("R109: refund racing check-in on the same ticket: never both succeed", async () => {
    const s = await publishedEvent({ price_cents: 500 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    const [r, c] = await Promise.all([
      refund(s.org.id, paid.order.id, [t.id], s.owner.token),
      checkIn(s.org.id, s.event.id, t.code, s.staff.token),
    ]);
    expect(r.status).toBeLessThan(500);
    expect(c.status).toBeLessThan(500);
    expect(r.status === 201 && c.status === 200).toBe(false);
    const order = await get(`/api/orders/${paid.order.id}`, buyer.token);
    const status = order.body.tickets[0].status;
    if (r.status === 201) expect(status).toBe("void");
    if (c.status === 200) expect(status).toBe("checked_in");
  });

  it("R104 R22: staff gets 403 forbidden; the buyer and outsiders get 404", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expectError(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.staff.token), 403, "forbidden");
    expectError(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.outsider.token), 404, "not_found");
    expectError(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], buyer.token), 404, "not_found");
  });

  it("R104 R12: an order of another org via your own org's path is 404", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const otherOwner = await newUser();
    const otherOrg = await newOrg(otherOwner.token);
    const res = await refund(otherOrg.id, paid.order.id, [paid.tickets[0].id], otherOwner.token);
    expectError(res, 404, "not_found");
  });

  it("R104: no token is 401; unknown order is 404", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expectError(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], ""), 401, "unauthenticated");
    expectError(
      await refund(s.org.id, "00000000-0000-4000-8000-000000000000", [paid.tickets[0].id], s.owner.token),
      404,
      "not_found",
    );
  });

  it("R83 R110: Idempotency-Key is required on refunds (400)", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const res = await post(
      `/api/orgs/${s.org.id}/orders/${paid.order.id}/refunds`,
      { ticket_ids: [paid.tickets[0].id] },
      s.owner.token,
    );
    expectError(res, 400);
  });
});

describe("F8 ledger", () => {
  it("R112 R114 R111 R93: entries and summary after a payment and a refund", async () => {
    const s = await publishedEvent({ price_cents: 2500 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);
    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token), 201);

    const l = await ledger(s.org.id, s.owner.token);
    expect(Object.keys(l).sort()).toEqual(["items", "next_cursor", "summary"]);
    expect(l.next_cursor).toBeNull();
    expect(l.items).toHaveLength(2);
    const [p, r] = l.items; // oldest first
    expect(p.type).toBe("payment");
    expect(p.amount_cents).toBe(5000);
    expect(r.type).toBe("refund");
    expect(r.amount_cents).toBe(2500);
    for (const e of l.items) {
      expect(Number.isInteger(e.amount_cents)).toBe(true);
      expectIsoZ(e.created_at);
    }
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(l.summary).toEqual({ gross_cents: 5000, refunded_cents: 2500, net_cents: 2500, fees_cents: 0, tax_cents: 0 });
  });

  it("R112: summary covers the whole org whatever page is returned", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await buy(s.event.id, s.tt.id, 2, buyer.token);
    const p3 = await buy(s.event.id, s.tt.id, 3, buyer.token);
    expectStatus(await refund(s.org.id, p3.order.id, [p3.tickets[0].id], s.owner.token), 201);

    const full = await ledger(s.org.id, s.owner.token);
    const page1 = await ledger(s.org.id, s.owner.token, "?limit=1");
    expect(page1.items).toHaveLength(1);
    expect(page1.next_cursor).toBeTypeOf("string");
    expect(page1.summary).toEqual(full.summary);
    const page2 = await ledger(s.org.id, s.owner.token, `?limit=1&cursor=${encodeURIComponent(page1.next_cursor)}`);
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].id).not.toBe(page1.items[0].id);
    expect(page2.summary).toEqual(full.summary);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(full.summary).toEqual({ gross_cents: 6000, refunded_cents: 1000, net_cents: 5000, fees_cents: 0, tax_cents: 0 });
  });

  it("R113: a payment entry is unchanged after its order is refunded", async () => {
    const s = await publishedEvent({ price_cents: 800 });
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const before = (await ledger(s.org.id, s.owner.token)).items;
    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token), 201);
    const after = (await ledger(s.org.id, s.owner.token)).items;
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
    const l = await ledger(s.org.id, s.owner.token);
    expect(l.summary.gross_cents).toBe(800); // gross keeps refunded orders (R115)
  });

  it("R81 R112: free orders write no ledger entry", async () => {
    const s = await publishedEvent({ price_cents: 0 });
    const buyer = await newUser();
    const order = await buy(s.event.id, s.tt.id, 2, buyer.token);
    expect(order.order.status).toBe("paid");
    const l = await ledger(s.org.id, s.owner.token);
    expect(l.items).toHaveLength(0);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(l.summary).toEqual({ gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });

  it("R112 R22: staff gets 403, outsiders 404, no token 401", async () => {
    const s = await publishedEvent();
    expectError(await get(`/api/orgs/${s.org.id}/ledger`, s.staff.token), 403, "forbidden");
    expectError(await get(`/api/orgs/${s.org.id}/ledger`, s.outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${s.org.id}/ledger`), 401, "unauthenticated");
  });

  it("R115: ledger balances after concurrent buying and refunding", async () => {
    const s = await publishedEvent({ price_cents: 1300, quantity: 200 });
    const buyers = await Promise.all(Array.from({ length: 10 }, () => newUser()));
    const bought = await race(10, (i) => buy(s.event.id, s.tt.id, 2, buyers[i]!.token));
    const ok = bought.filter((b: any) => b && b.order && b.order.status === "paid") as any[];
    expect(ok.length).toBeGreaterThan(0);
    const gross = ok.reduce((sum, b) => sum + b.order.total_cents, 0);
    expect(gross).toBe(ok.length * 2600);

    // Refund one ticket of every order concurrently, plus duplicate attempts on the same tickets.
    const targets = ok.flatMap((b) => [b, b]);
    const refunds = await race(targets.length, (i) =>
      refund(s.org.id, targets[i].order.id, [targets[i].tickets[0].id], s.owner.token),
    );
    expect(refunds.filter((r) => r.status >= 500)).toHaveLength(0);
    const succeeded = refunds.filter((r) => r.status === 201);
    expect(succeeded).toHaveLength(ok.length);
    const refunded = succeeded.reduce((sum, r) => sum + r.body.refund.amount_cents, 0);
    expect(refunded).toBe(ok.length * 1300);

    const l = await ledger(s.org.id, s.owner.token);
    expect(l.summary.gross_cents).toBe(gross);
    expect(l.summary.refunded_cents).toBe(refunded);
    expect(l.summary.net_cents).toBe(gross - refunded);
    const all = await get(`/api/orgs/${s.org.id}/ledger?limit=100`, s.owner.token);
    const payments = all.body.items.filter((e: any) => e.type === "payment");
    const refundEntries = all.body.items.filter((e: any) => e.type === "refund");
    expect(payments).toHaveLength(ok.length);
    expect(refundEntries).toHaveLength(ok.length);
    expect((await ticketType(s.event.id, s.tt.id)).remaining).toBe(200 - ok.length);
  });
});
