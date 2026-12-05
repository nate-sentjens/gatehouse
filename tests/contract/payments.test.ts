// F7: mock payments, expiry and order cancellation (R88–R96).
import { describe, expect, it } from "vitest";
import { expectError, get, post } from "./lib/client";
import { byStatus, race } from "./lib/race";
import {
  CARD_DECLINED,
  CARD_OK,
  createOrder,
  expectStatus,
  holdSecondsOf,
  newUser,
  pay,
  publishedEvent,
  sleep,
  ticketType,
  waitUntil,
} from "./fixtures";

const line = (ticket_type_id: string, quantity: number) => ({ ticket_type_id, quantity });

async function pendingOrder(quantity = 2, tt: Record<string, unknown> = { quantity: 10, price_cents: 1500 }) {
  const ctx = await publishedEvent(tt);
  const buyer = await newUser();
  const res = await createOrder(ctx.event.id, buyer.token, [line(ctx.tt.id, quantity)]);
  expectStatus(res, 201);
  return { ...ctx, buyer, order: res.body.order };
}

async function ledger(orgId: string, token: string) {
  const res = await get(`/api/orgs/${orgId}/ledger?limit=100`, token);
  expectStatus(res, 200);
  return res.body;
}

/** Wait past the order's hold. Fails clearly if the stack uses a long hold. */
async function waitForExpiry(order: any) {
  const hold = holdSecondsOf(order);
  if (hold > 20) {
    throw new Error(
      `ORDER_HOLD_SECONDS looks like ${Math.round(hold)}s; start the stack with the short hold from .harness/commands.env`,
    );
  }
  await sleep(hold * 1000 + 2000);
}

describe("F7 payments", () => {
  it("R88 R93: card 4242… pays the order, stores card_last4 and issues one ticket per unit", async () => {
    const { buyer, order } = await pendingOrder(3);
    const res = await pay(order.id, buyer.token, CARD_OK);
    expectStatus(res, 200);
    expect(res.body.order.id).toBe(order.id);
    expect(res.body.order.status).toBe("paid");
    expect(res.body.order.card_last4).toBe("4242");
    expect(res.body.tickets).toHaveLength(3);
    for (const t of res.body.tickets) {
      expect(t.status).toBe("valid");
      expect(t.code).toBeTypeOf("string");
    }
    const view = await get(`/api/orders/${order.id}`, buyer.token);
    expectStatus(view, 200);
    expect(view.body.order.status).toBe("paid");
    expect(view.body.tickets).toHaveLength(3);
  });

  it("R93: a successful payment writes one payment ledger entry for the order total", async () => {
    const { buyer, order, org, owner } = await pendingOrder(2);
    expectStatus(await pay(order.id, buyer.token), 200);
    const l = await ledger(org.id, owner.token);
    const payments = l.items.filter((e: any) => e.type === "payment");
    expect(payments).toHaveLength(1);
    expect(payments[0].amount_cents).toBe(order.total_cents);
    expect(l.summary.gross_cents).toBe(order.total_cents);
  });

  it("R89: card 4000…0002 → 402 payment_declined and the order stays pending", async () => {
    const { buyer, order, event, tt } = await pendingOrder(2);
    expectError(await pay(order.id, buyer.token, CARD_DECLINED), 402, "payment_declined");
    const view = await get(`/api/orders/${order.id}`, buyer.token);
    expect(view.body.order.status).toBe("pending");
    expect((await ticketType(event.id, tt.id)).remaining).toBe(8);
    // can still pay afterwards
    expectStatus(await pay(order.id, buyer.token, CARD_OK), 200);
  });

  it("R90: any other card value → 400 invalid_card", async () => {
    const { buyer, order } = await pendingOrder(1);
    for (const card of ["4111111111111111", "4242", "", "abcd"]) {
      expectError(await pay(order.id, buyer.token, card), 400, "invalid_card");
    }
    const notString = await post(`/api/orders/${order.id}/pay`, { card_number: 4242424242424242 }, buyer.token);
    expect(notString.status).toBe(400);
    const missing = await post(`/api/orders/${order.id}/pay`, {}, buyer.token);
    expect(missing.status).toBe(400);
    expect((await get(`/api/orders/${order.id}`, buyer.token)).body.order.status).toBe("pending");
  });

  it("R91: paying a non-pending order → 409 invalid_order_state", async () => {
    const { buyer, order } = await pendingOrder(1);
    expectStatus(await pay(order.id, buyer.token), 200);
    expectError(await pay(order.id, buyer.token), 409, "invalid_order_state");
    const { buyer: b2, order: o2 } = await pendingOrder(1);
    expectStatus(await post(`/api/orders/${o2.id}/cancel`, undefined, b2.token), 200);
    expectError(await pay(o2.id, b2.token), 409, "invalid_order_state");
  });

  it("R91: 10 concurrent pays charge once and issue tickets once", async () => {
    const { buyer, order, org, owner } = await pendingOrder(3);
    const res = await race(10, () => pay(order.id, buyer.token));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    const counts = byStatus(res);
    expect(counts[200]).toBe(1);
    expect(counts[409]).toBe(9);
    const l = await ledger(org.id, owner.token);
    expect(l.items.filter((e: any) => e.type === "payment" && e.order_id === order.id)).toHaveLength(1);
    expect(l.summary.gross_cents).toBe(order.total_cents);
    const view = await get(`/api/orders/${order.id}`, buyer.token);
    expect(view.body.tickets).toHaveLength(3);
  });

  it("R92: the full card number never appears in responses", async () => {
    const { buyer, order, org, owner } = await pendingOrder(1);
    const paid = await pay(order.id, buyer.token);
    const declinedCtx = await pendingOrder(1);
    const declined = await pay(declinedCtx.order.id, declinedCtx.buyer.token, CARD_DECLINED);
    const bodies = [
      paid,
      declined,
      await get(`/api/orders/${order.id}`, buyer.token),
      await get(`/api/orders/${order.id}`, owner.token),
      await get(`/api/me/orders`, buyer.token),
      await get(`/api/orgs/${org.id}/orders`, owner.token),
      await get(`/api/orgs/${org.id}/ledger`, owner.token),
      await get(`/api/orders/${declinedCtx.order.id}`, declinedCtx.buyer.token),
    ].map((r) => JSON.stringify(r.body));
    for (const b of bodies) {
      expect(b).not.toContain(CARD_OK);
      expect(b).not.toContain(CARD_DECLINED);
    }
  });

  it("R26 R88 R96: owner/staff paying or cancelling someone else's order → 403; others → 404", async () => {
    const { buyer, order, owner, staff, outsider } = await pendingOrder(1);
    for (const token of [owner.token, staff.token]) {
      expectError(await pay(order.id, token), 403, "forbidden");
      expectError(await post(`/api/orders/${order.id}/cancel`, undefined, token), 403, "forbidden");
    }
    expectError(await pay(order.id, outsider.token), 404, "not_found");
    expectError(await post(`/api/orders/${order.id}/cancel`, undefined, outsider.token), 404, "not_found");
    expectError(await pay(order.id, ""), 401, "unauthenticated");
    expectError(await post(`/api/orders/${order.id}/cancel`), 401, "unauthenticated");
    expectError(await pay("00000000-0000-4000-8000-000000000000", buyer.token), 404, "not_found");
    expect((await get(`/api/orders/${order.id}`, buyer.token)).body.order.status).toBe("pending");
  });
});

describe("F7 cancellation and expiry", () => {
  it("R96: cancelling a pending order → 200 cancelled and inventory released immediately", async () => {
    const { buyer, order, event, tt } = await pendingOrder(4);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(6);
    const res = await post(`/api/orders/${order.id}/cancel`, undefined, buyer.token);
    expectStatus(res, 200);
    expect(res.body.order.status).toBe("cancelled");
    expect((await ticketType(event.id, tt.id)).remaining).toBe(10);
  });

  it("R96: cancelling a non-pending order → 409 invalid_order_state", async () => {
    const { buyer, order } = await pendingOrder(1);
    expectStatus(await pay(order.id, buyer.token), 200);
    expectError(await post(`/api/orders/${order.id}/cancel`, undefined, buyer.token), 409, "invalid_order_state");
    const c = await pendingOrder(1);
    expectStatus(await post(`/api/orders/${c.order.id}/cancel`, undefined, c.buyer.token), 200);
    expectError(await post(`/api/orders/${c.order.id}/cancel`, undefined, c.buyer.token), 409, "invalid_order_state");
  });

  it("R91 R96: concurrent pay and cancel → exactly one wins", async () => {
    const { buyer, order, event, tt } = await pendingOrder(2);
    const res = await race(10, (i) =>
      i % 2 === 0 ? pay(order.id, buyer.token) : post(`/api/orders/${order.id}/cancel`, undefined, buyer.token),
    );
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(res.filter((r) => r.status === 200)).toHaveLength(1);
    const final = (await get(`/api/orders/${order.id}`, buyer.token)).body.order.status;
    expect(["paid", "cancelled"]).toContain(final);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(final === "paid" ? 8 : 10);
  });

  it(
    "R94: an unpaid order past expires_at becomes expired and its inventory is released",
    async () => {
      const { buyer, order, event, tt } = await pendingOrder(3);
      expect((await ticketType(event.id, tt.id)).remaining).toBe(7);
      await waitForExpiry(order);
      const view = await waitUntil(
        () => get(`/api/orders/${order.id}`, buyer.token),
        (r) => r.body?.order?.status === "expired",
        5000,
      );
      expect(view.body.order.status).toBe("expired");
      expect((await ticketType(event.id, tt.id)).remaining).toBe(10);
    },
    45_000,
  );

  it(
    "R95: paying or cancelling after expires_at → 409 invalid_order_state",
    async () => {
      const ctx = await pendingOrder(1);
      const ctx2 = await pendingOrder(1);
      await waitForExpiry(ctx.order);
      expectError(await pay(ctx.order.id, ctx.buyer.token), 409, "invalid_order_state");
      expectError(
        await post(`/api/orders/${ctx2.order.id}/cancel`, undefined, ctx2.buyer.token),
        409,
        "invalid_order_state",
      );
      expect((await get(`/api/orders/${ctx.order.id}`, ctx.buyer.token)).body.order.status).toBe("expired");
    },
    45_000,
  );

  it(
    "R94: an expired hold lets other buyers purchase the released inventory",
    async () => {
      const { buyer, order, event, tt } = await pendingOrder(10);
      const other = await newUser();
      expectError(await createOrder(event.id, other.token, [line(tt.id, 1)]), 409, "sold_out");
      await waitForExpiry(order);
      expectStatus(await createOrder(event.id, other.token, [line(tt.id, 1)]), 201);
      void buyer;
    },
    45_000,
  );
});
