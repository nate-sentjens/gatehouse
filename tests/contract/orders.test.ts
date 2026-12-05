// F6: orders, holds, idempotency, order and ticket views (R74–R87, R98–R103).
import { describe, expect, it } from "vitest";
import { api, expectError, get, post, uniq } from "./lib/client";
import { byStatus, race } from "./lib/race";
import {
  addMember,
  buy,
  createOrder,
  expectIsoZ,
  expectStatus,
  idemKey,
  newEvent,
  newOrg,
  newTicketType,
  newUser,
  publishedEvent,
  ticketType,
} from "./fixtures";

const line = (ticket_type_id: string, quantity: number) => ({ ticket_type_id, quantity });

async function ledgerSummary(orgId: string, token: string) {
  const res = await get(`/api/orgs/${orgId}/ledger`, token);
  expectStatus(res, 200);
  return res.body.summary;
}

async function myOrders(token: string) {
  const res = await get(`/api/me/orders?limit=100`, token);
  expectStatus(res, 200);
  return res.body.items as any[];
}

describe("F6 order creation", () => {
  it("R74 R80: creates a pending order with expires_at, total_cents and items", async () => {
    const { event, tt } = await publishedEvent({ price_cents: 2500, quantity: 10 });
    const buyer = await newUser();
    const res = await createOrder(event.id, buyer.token, [line(tt.id, 2)]);
    expectStatus(res, 201);
    const { order, tickets } = res.body;
    expect(order.id).toBeTypeOf("string");
    expect(order.status).toBe("pending");
    expect(order.total_cents).toBe(5000);
    expect(Number.isInteger(order.total_cents)).toBe(true);
    expectIsoZ(order.expires_at);
    expect(new Date(order.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect(Array.isArray(order.items)).toBe(true);
    expect(order.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ ticket_type_id: tt.id, quantity: 2 })]),
    );
    expect(Array.isArray(tickets)).toBe(true);
  });

  it("R80 R67: a pending order holds inventory (remaining drops)", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const buyer = await newUser();
    expectStatus(await createOrder(event.id, buyer.token, [line(tt.id, 3)]), 201);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(7);
  });

  it("R74: requires authentication", async () => {
    const { event, tt } = await publishedEvent();
    const noToken = await api("POST", `/api/events/${event.id}/orders`, {
      body: { items: [line(tt.id, 1)] },
      headers: { "Idempotency-Key": idemKey() },
    });
    expectError(noToken, 401, "unauthenticated");
    const badToken = await createOrder(event.id, "not-a-real-token-xxxxxxxxxxxxxxxx", [line(tt.id, 1)]);
    expectError(badToken, 401, "unauthenticated");
  });

  it("R75: draft, cancelled and unknown events return 404", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    const draft = await newEvent(org.id, owner.token);
    const draftTt = await newTicketType(org.id, draft.id, owner.token);
    const buyer = await newUser();
    expectError(await createOrder(draft.id, buyer.token, [line(draftTt.id, 1)]), 404, "not_found");

    const { event, tt, org: org2, owner: owner2 } = await publishedEvent();
    const cancel = await post(`/api/orgs/${org2.id}/events/${event.id}/cancel`, undefined, owner2.token);
    expectStatus(cancel, 200);
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 1)]), 404, "not_found");

    expectError(
      await createOrder("00000000-0000-4000-8000-000000000000", buyer.token, [line(tt.id, 1)]),
      404,
      "not_found",
    );
  });

  it("R76: all-or-nothing — one unfillable line holds nothing and returns 409 sold_out", async () => {
    const { event, tt, org, owner } = await publishedEvent({ quantity: 10 });
    const small = await newTicketType(org.id, event.id, owner.token, { quantity: 1 });
    const buyer = await newUser();
    const res = await createOrder(event.id, buyer.token, [line(tt.id, 2), line(small.id, 2)]);
    expectError(res, 409, "sold_out");
    expect((await ticketType(event.id, tt.id)).remaining).toBe(10);
    expect((await ticketType(event.id, small.id)).remaining).toBe(1);
    expect(await myOrders(buyer.token)).toHaveLength(0);
  });

  it("R77: a ticket type from another event returns 400 validation_error", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const buyer = await newUser();
    expectError(await createOrder(a.event.id, buyer.token, [line(b.tt.id, 1)]), 400, "validation_error");
    expectError(
      await createOrder(a.event.id, buyer.token, [line("00000000-0000-4000-8000-000000000000", 1)]),
      400,
      "validation_error",
    );
  });

  it("R74: invalid items shapes return 400 validation_error", async () => {
    const { event, tt } = await publishedEvent();
    const buyer = await newUser();
    const send = (body: unknown) =>
      api("POST", `/api/events/${event.id}/orders`, {
        body,
        token: buyer.token,
        headers: { "Idempotency-Key": idemKey() },
      });
    expectError(await send({}), 400, "validation_error");
    expectError(await send({ items: [] }), 400, "validation_error");
    expectError(await send({ items: "x" }), 400, "validation_error");
    expectError(await send({ items: [{ ticket_type_id: tt.id }] }), 400, "validation_error");
    expectError(await send({ items: [{ ticket_type_id: tt.id, quantity: 0 }] }), 400, "validation_error");
    expectError(await send({ items: [{ ticket_type_id: tt.id, quantity: 1.5 }] }), 400, "validation_error");
    expectError(await send({ items: [{ ticket_type_id: tt.id, quantity: "1" }] }), 400, "validation_error");
  });

  it("R78: lines for one ticket type are summed against max_per_order", async () => {
    const { event, tt } = await publishedEvent({ quantity: 100, max_per_order: 4 });
    const buyer = await newUser();
    expectError(
      await createOrder(event.id, buyer.token, [line(tt.id, 3), line(tt.id, 2)]),
      400,
      "max_per_order_exceeded",
    );
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 5)]), 400, "max_per_order_exceeded");
    const ok = await createOrder(event.id, buyer.token, [line(tt.id, 2), line(tt.id, 2)]);
    expectStatus(ok, 201);
    expect(ok.body.order.total_cents).toBe(4 * tt.price_cents);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(96);
  });

  it("R78: max_per_order defaults to 10", async () => {
    const { event, tt } = await publishedEvent({ quantity: 100 });
    const buyer = await newUser();
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 11)]), 400, "max_per_order_exceeded");
    expectStatus(await createOrder(event.id, buyer.token, [line(tt.id, 10)]), 201);
  });

  it("R79: ordering before sales_start or after sales_end returns 409 sales_closed", async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const early = await publishedEvent({ sales_start: future });
    const buyer = await newUser();
    expectError(await createOrder(early.event.id, buyer.token, [line(early.tt.id, 1)]), 409, "sales_closed");
    const late = await publishedEvent({ sales_end: past });
    expectError(await createOrder(late.event.id, buyer.token, [line(late.tt.id, 1)]), 409, "sales_closed");
  });

  it("R79: ordering after the event has started returns 409 sales_closed", async () => {
    const started = await publishedEvent(
      {},
      { starts_at_local: "2020-01-01T10:00", ends_at_local: "2030-01-01T10:00" },
    );
    const buyer = await newUser();
    expectError(
      await createOrder(started.event.id, buyer.token, [line(started.tt.id, 1)]),
      409,
      "sales_closed",
    );
  });

  it("R81: a zero-total order is paid immediately with tickets and no ledger entry", async () => {
    const { event, tt, org, owner } = await publishedEvent({ price_cents: 0, quantity: 10 });
    const before = await ledgerSummary(org.id, owner.token);
    const buyer = await newUser();
    const res = await createOrder(event.id, buyer.token, [line(tt.id, 2)]);
    expectStatus(res, 201);
    expect(res.body.order.status).toBe("paid");
    expect(res.body.order.total_cents).toBe(0);
    expect(res.body.tickets).toHaveLength(2);
    for (const t of res.body.tickets) expect(t.status).toBe("valid");
    expect(await ledgerSummary(org.id, owner.token)).toEqual(before);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(8);
  });
});

describe("F6 overselling under concurrency", () => {
  it("R82: 30 concurrent buyers of 1 against quantity 10 → exactly 10 orders", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const buyers = await Promise.all(Array.from({ length: 30 }, () => newUser()));
    const res = await race(30, (i) => createOrder(event.id, buyers[i]!.token, [line(tt.id, 1)]));
    const counts = byStatus(res);
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(counts[201]).toBe(10);
    expect(counts[409]).toBe(20);
    for (const r of res.filter((r) => r.status === 409)) expectError(r, 409, "sold_out");
    expect((await ticketType(event.id, tt.id)).remaining).toBe(0);
  });

  it("R82: concurrent multi-quantity orders never exceed quantity", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const buyers = await Promise.all(Array.from({ length: 12 }, () => newUser()));
    const res = await race(12, (i) => createOrder(event.id, buyers[i]!.token, [line(tt.id, 3)]));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    const ok = res.filter((r) => r.status === 201);
    expect(ok).toHaveLength(3);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(1);
  });

  it("R82 R76: concurrent two-line orders keep both ticket types consistent", async () => {
    const { event, tt, org, owner } = await publishedEvent({ quantity: 5 });
    const other = await newTicketType(org.id, event.id, owner.token, { quantity: 5 });
    const buyers = await Promise.all(Array.from({ length: 10 }, () => newUser()));
    const res = await race(10, (i) =>
      createOrder(event.id, buyers[i]!.token, [line(tt.id, 1), line(other.id, 1)]),
    );
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(res.filter((r) => r.status === 201)).toHaveLength(5);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(0);
    expect((await ticketType(event.id, other.id)).remaining).toBe(0);
  });
});

describe("F6 idempotency", () => {
  it("R83: missing, empty, too long or non-printable Idempotency-Key → 400", async () => {
    const { event, tt } = await publishedEvent();
    const buyer = await newUser();
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 1)], null), 400, "validation_error");
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 1)], ""), 400, "validation_error");
    expectError(
      await createOrder(event.id, buyer.token, [line(tt.id, 1)], "k".repeat(256)),
      400,
      "validation_error",
    );
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 1)], "ké"), 400, "validation_error");
    expect(await myOrders(buyer.token)).toHaveLength(0);
    // 255 printable characters are accepted.
    expectStatus(await createOrder(event.id, buyer.token, [line(tt.id, 1)], "k".repeat(255)), 201);
  });

  it("R84: same key and body replays the original response and creates nothing", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const buyer = await newUser();
    const key = idemKey();
    const first = await createOrder(event.id, buyer.token, [line(tt.id, 2)], key);
    expectStatus(first, 201);
    const again = await createOrder(event.id, buyer.token, [line(tt.id, 2)], key);
    expectStatus(again, 201);
    expect(again.body.order.id).toBe(first.body.order.id);
    expect(await myOrders(buyer.token)).toHaveLength(1);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(8);
  });

  it("R84: line order and splitting don't make a body different", async () => {
    const { event, tt, org, owner } = await publishedEvent({ quantity: 10 });
    const other = await newTicketType(org.id, event.id, owner.token, { quantity: 10 });
    const buyer = await newUser();
    const key = idemKey();
    const first = await createOrder(event.id, buyer.token, [line(tt.id, 2), line(other.id, 1)], key);
    expectStatus(first, 201);
    const reordered = await createOrder(event.id, buyer.token, [line(other.id, 1), line(tt.id, 2)], key);
    expectStatus(reordered, 201);
    expect(reordered.body.order.id).toBe(first.body.order.id);
    const split = await createOrder(
      event.id,
      buyer.token,
      [line(tt.id, 1), line(other.id, 1), line(tt.id, 1)],
      key,
    );
    expectStatus(split, 201);
    expect(split.body.order.id).toBe(first.body.order.id);
    expect(await myOrders(buyer.token)).toHaveLength(1);
  });

  it("R85: same key with a different body → 409 idempotency_conflict", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const buyer = await newUser();
    const key = idemKey();
    expectStatus(await createOrder(event.id, buyer.token, [line(tt.id, 1)], key), 201);
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 2)], key), 409, "idempotency_conflict");
    expect(await myOrders(buyer.token)).toHaveLength(1);
  });

  it("R85: same key on a different event → 409 idempotency_conflict", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const buyer = await newUser();
    const key = idemKey();
    expectStatus(await createOrder(a.event.id, buyer.token, [line(a.tt.id, 1)], key), 201);
    expectError(await createOrder(b.event.id, buyer.token, [line(b.tt.id, 1)], key), 409, "idempotency_conflict");
  });

  it("R86: a failed request doesn't use up its key", async () => {
    const { event, tt, org, owner } = await publishedEvent({ quantity: 1 });
    const buyer = await newUser();
    const key = idemKey();
    // 409 sold_out with this key...
    expectError(await createOrder(event.id, buyer.token, [line(tt.id, 2)], key), 409, "sold_out");
    // ...then the same key with a different, valid body succeeds.
    const ok = await createOrder(event.id, buyer.token, [line(tt.id, 1)], key);
    expectStatus(ok, 201);
    // 400 then success with the same key
    const tt2 = await newTicketType(org.id, event.id, owner.token, { quantity: 5, max_per_order: 2 });
    const key2 = idemKey();
    expectError(await createOrder(event.id, buyer.token, [line(tt2.id, 3)], key2), 400, "max_per_order_exceeded");
    expectStatus(await createOrder(event.id, buyer.token, [line(tt2.id, 2)], key2), 201);
  });

  it("R83: keys are scoped per user", async () => {
    const { event, tt } = await publishedEvent({ quantity: 10 });
    const a = await newUser();
    const b = await newUser();
    const key = idemKey();
    const ra = await createOrder(event.id, a.token, [line(tt.id, 1)], key);
    const rb = await createOrder(event.id, b.token, [line(tt.id, 1)], key);
    expectStatus(ra, 201);
    expectStatus(rb, 201);
    expect(ra.body.order.id).not.toBe(rb.body.order.id);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(8);
  });

  it("R87: 20 concurrent requests with the same key produce exactly one order", async () => {
    const { event, tt } = await publishedEvent({ quantity: 50 });
    const buyer = await newUser();
    const key = idemKey();
    const res = await race(20, () => createOrder(event.id, buyer.token, [line(tt.id, 2)], key));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    const ok = res.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.body.order.id)).size).toBe(1);
    expect(await myOrders(buyer.token)).toHaveLength(1);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(48);
  });
});

describe("F6 order and ticket views", () => {
  it("R98 R25: buyer and the org's owner and staff can view an order; others get 404", async () => {
    const { event, tt, owner, staff, outsider } = await publishedEvent();
    const buyer = await newUser();
    const created = await createOrder(event.id, buyer.token, [line(tt.id, 1)]);
    expectStatus(created, 201);
    const id = created.body.order.id;
    for (const token of [buyer.token, owner.token, staff.token]) {
      const r = await get(`/api/orders/${id}`, token);
      expectStatus(r, 200);
      expect(r.body.order.id).toBe(id);
      expect(Array.isArray(r.body.tickets)).toBe(true);
    }
    expectError(await get(`/api/orders/${id}`, outsider.token), 404, "not_found");
    // owner of a different org
    const otherOwner = await newUser();
    await newOrg(otherOwner.token);
    expectError(await get(`/api/orders/${id}`, otherOwner.token), 404, "not_found");
    expectError(await get(`/api/orders/${id}`), 401, "unauthenticated");
    expectError(await get(`/api/orders/00000000-0000-4000-8000-000000000000`, buyer.token), 404, "not_found");
  });

  it("R99: /api/me/orders lists only the caller's orders, oldest first", async () => {
    const { event, tt } = await publishedEvent({ quantity: 20 });
    const me = await newUser();
    const other = await newUser();
    const o1 = await createOrder(event.id, me.token, [line(tt.id, 1)]);
    const o2 = await createOrder(event.id, me.token, [line(tt.id, 2)]);
    expectStatus(await createOrder(event.id, other.token, [line(tt.id, 1)]), 201);
    const res = await get(`/api/me/orders`, me.token);
    expectStatus(res, 200);
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items.map((o: any) => o.id)).toEqual([o1.body.order.id, o2.body.order.id]);
    expectError(await get(`/api/me/orders`), 401, "unauthenticated");
  });

  it("R100 R103: /api/me/tickets lists tickets whose holder_email is the caller's", async () => {
    const { event, tt } = await publishedEvent({ quantity: 20 });
    const me = await newUser({ email: `${uniq("Mixed")}@Example.com` });
    const other = await newUser();
    const paid = await buy(event.id, tt.id, 2, me.token);
    await buy(event.id, tt.id, 1, other.token);
    for (const t of paid.tickets) expect(t.holder_email.toLowerCase()).toBe(me.email.toLowerCase());
    const res = await get(`/api/me/tickets`, me.token);
    expectStatus(res, 200);
    expect(res.body.items).toHaveLength(2);
    expect(res.body.items.map((t: any) => t.id).sort()).toEqual(paid.tickets.map((t: any) => t.id).sort());
    expect(res.body.next_cursor).toBeNull();
    expectError(await get(`/api/me/tickets`), 401, "unauthenticated");
  });

  it("R101: org order list is for owner and staff; outsiders get 404", async () => {
    const { event, tt, org, owner, staff, outsider } = await publishedEvent({ quantity: 20 });
    const buyer = await newUser();
    const a = await createOrder(event.id, buyer.token, [line(tt.id, 1)]);
    const b = await buy(event.id, tt.id, 1, buyer.token);
    for (const token of [owner.token, staff.token]) {
      const res = await get(`/api/orgs/${org.id}/orders`, token);
      expectStatus(res, 200);
      const ids = res.body.items.map((o: any) => o.id);
      expect(ids).toEqual([a.body.order.id, b.order.id]);
    }
    expectError(await get(`/api/orgs/${org.id}/orders`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/orders`, buyer.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/orders`), 401, "unauthenticated");
  });

  it("R101: org order list excludes other orgs' orders", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const buyer = await newUser();
    await buy(b.event.id, b.tt.id, 1, buyer.token);
    const res = await get(`/api/orgs/${a.org.id}/orders`, a.owner.token);
    expectStatus(res, 200);
    expect(res.body.items).toHaveLength(0);
  });

  it("R102: ticket codes are long, unique and not sequential", async () => {
    const { event, tt } = await publishedEvent({ quantity: 20 });
    const buyer = await newUser();
    const { tickets } = await buy(event.id, tt.id, 10, buyer.token);
    expect(tickets).toHaveLength(10);
    const codes: string[] = tickets.map((t: any) => t.code);
    for (const c of codes) {
      expect(c).toBeTypeOf("string");
      // >= 128 bits: at least 22 base64 chars / 32 hex chars.
      expect(c.length).toBeGreaterThanOrEqual(22);
    }
    expect(new Set(codes).size).toBe(codes.length);
    const numeric = codes.every((c) => /^\d+$/.test(c));
    expect(numeric).toBe(false);
    // No shared long prefix (not a counter)
    const prefix = (x: string, y: string) => {
      let i = 0;
      while (i < x.length && x[i] === y[i]) i++;
      return i;
    };
    expect(prefix(codes[0]!, codes[1]!)).toBeLessThan(12);
  });

  it("R103: holder_email defaults to the buyer's email", async () => {
    const { event, tt } = await publishedEvent();
    const buyer = await newUser();
    const { tickets } = await buy(event.id, tt.id, 2, buyer.token);
    for (const t of tickets) {
      expect(t.holder_email.toLowerCase()).toBe(buyer.email.toLowerCase());
      expect(t.ticket_type_id).toBe(tt.id);
    }
  });

  it("R25: an org member viewing an order in their org still can't see orders of another org", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const buyer = await newUser();
    const order = await buy(b.event.id, b.tt.id, 1, buyer.token);
    // a's staff joins nothing in b → 404
    expectError(await get(`/api/orders/${order.order.id}`, a.staff.token), 404, "not_found");
    // adding a.staff to b makes it visible
    await addMember(b.org.id, b.owner.token, a.staff.email, "staff");
    expectStatus(await get(`/api/orders/${order.order.id}`, a.staff.token), 200);
  });
});
