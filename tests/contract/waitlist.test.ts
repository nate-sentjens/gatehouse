// F9: waitlist and promotion on released inventory (R97, R116–R123).
import { describe, expect, it } from "vitest";
import { del, expectError, get, post } from "./lib/client";
import { race } from "./lib/race";
import {
  buy,
  createOrder,
  expectStatus,
  holdSecondsOf,
  newEvent,
  newTicketType,
  newUser,
  publishedEvent,
  refund,
  sleep,
  ticketType,
  waitUntil,
  type User,
} from "./fixtures";

const line = (ticket_type_id: string, quantity: number) => ({ ticket_type_id, quantity });
const wl = (eventId: string, ttId: string) => `/api/events/${eventId}/ticket-types/${ttId}/waitlist`;

const join = (eventId: string, ttId: string, token: string) => post(wl(eventId, ttId), undefined, token);
const leave = (eventId: string, ttId: string, token: string) => del(wl(eventId, ttId), token);
const position = (eventId: string, ttId: string, token: string) => get(`${wl(eventId, ttId)}/me`, token);

/** A published event whose single ticket type (quantity n) is held by one pending order. */
async function soldOutByPending(n = 1, tt: Record<string, unknown> = {}) {
  const ctx = await publishedEvent({ quantity: n, price_cents: 1000, ...tt });
  const holder = await newUser();
  const created = await createOrder(ctx.event.id, holder.token, [line(ctx.tt.id, n)]);
  expectStatus(created, 201);
  return { ...ctx, holder, holdOrder: created.body.order };
}

async function ordersOf(user: User) {
  const res = await get(`/api/me/orders?limit=100`, user.token);
  expectStatus(res, 200);
  return res.body.items as any[];
}

async function waitForPromotion(user: User, timeoutMs = 5000) {
  return waitUntil(
    () => ordersOf(user),
    (orders) => orders.length > 0,
    timeoutMs,
  );
}

describe("F9 joining and leaving", () => {
  it("R116: joining when remaining > 0 → 409 not_sold_out", async () => {
    const { event, tt } = await publishedEvent({ quantity: 5 });
    const u = await newUser();
    expectError(await join(event.id, tt.id, u.token), 409, "not_sold_out");
  });

  it("R116 R117: positions start at 1 and are first come, first served", async () => {
    const { event, tt } = await soldOutByPending(1);
    const users = [await newUser(), await newUser(), await newUser()];
    for (let i = 0; i < users.length; i++) {
      const r = await join(event.id, tt.id, users[i]!.token);
      expectStatus(r, 201);
      expect(r.body.position).toBe(i + 1);
    }
    for (let i = 0; i < users.length; i++) {
      const r = await position(event.id, tt.id, users[i]!.token);
      expectStatus(r, 200);
      expect(r.body.position).toBe(i + 1);
    }
  });

  it("R116: joining twice → 409 already_on_waitlist", async () => {
    const { event, tt } = await soldOutByPending(1);
    const u = await newUser();
    expectStatus(await join(event.id, tt.id, u.token), 201);
    expectError(await join(event.id, tt.id, u.token), 409, "already_on_waitlist");
  });

  it("R116: requires authentication", async () => {
    const { event, tt } = await soldOutByPending(1);
    expectError(await post(wl(event.id, tt.id)), 401, "unauthenticated");
    expectError(await del(wl(event.id, tt.id)), 401, "unauthenticated");
    expectError(await get(`${wl(event.id, tt.id)}/me`), 401, "unauthenticated");
  });

  it("R116: unpublished, unknown event or foreign ticket type → 404", async () => {
    const ctx = await publishedEvent({ quantity: 1 });
    const draft = await newEvent(ctx.org.id, ctx.owner.token);
    const draftTt = await newTicketType(ctx.org.id, draft.id, ctx.owner.token, { quantity: 1 });
    const u = await newUser();
    expectError(await join(draft.id, draftTt.id, u.token), 404, "not_found");
    expectError(await join("00000000-0000-4000-8000-000000000000", ctx.tt.id, u.token), 404, "not_found");
    const other = await publishedEvent();
    expectError(await join(ctx.event.id, other.tt.id, u.token), 404, "not_found");
  });

  it("R116: an event that has started → 409 sales_closed", async () => {
    const ctx = await publishedEvent(
      { quantity: 1 },
      { starts_at_local: "2020-01-01T10:00", ends_at_local: "2030-01-01T10:00" },
    );
    const u = await newUser();
    expectError(await join(ctx.event.id, ctx.tt.id, u.token), 409, "sales_closed");
  });

  it("R117 R118: leaving → 204 and everyone behind moves up", async () => {
    const { event, tt } = await soldOutByPending(1);
    const [a, b, c] = [await newUser(), await newUser(), await newUser()];
    for (const u of [a, b, c]) expectStatus(await join(event.id, tt.id, u.token), 201);
    const res = await leave(event.id, tt.id, a.token);
    expect(res.status).toBe(204);
    expectError(await position(event.id, tt.id, a.token), 404, "not_found");
    expect((await position(event.id, tt.id, b.token)).body.position).toBe(1);
    expect((await position(event.id, tt.id, c.token)).body.position).toBe(2);
  });

  it("R118 R119: leaving or querying without being on the list → 404", async () => {
    const { event, tt } = await soldOutByPending(1);
    const u = await newUser();
    expectError(await leave(event.id, tt.id, u.token), 404, "not_found");
    expectError(await position(event.id, tt.id, u.token), 404, "not_found");
  });

  it("R117: 15 concurrent joins get unique, dense positions 1..15", async () => {
    const { event, tt } = await soldOutByPending(1);
    const users = await Promise.all(Array.from({ length: 15 }, () => newUser()));
    const res = await race(15, (i) => join(event.id, tt.id, users[i]!.token));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(res.every((r) => r.status === 201)).toBe(true);
    const positions = res.map((r) => r.body.position).sort((x, y) => x - y);
    expect(positions).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it("R116: concurrent duplicate joins by one user → one 201, rest 409", async () => {
    const { event, tt } = await soldOutByPending(1);
    const u = await newUser();
    const res = await race(8, () => join(event.id, tt.id, u.token));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of res.filter((r) => r.status !== 201)) expectError(r, 409, "already_on_waitlist");
  });
});

describe("F9 promotion", () => {
  it("R97 R120: cancelling a pending order promotes the first in line to a pending 1-ticket order", async () => {
    const { event, tt, holder, holdOrder } = await soldOutByPending(1);
    const [a, b] = [await newUser(), await newUser()];
    expectStatus(await join(event.id, tt.id, a.token), 201);
    expectStatus(await join(event.id, tt.id, b.token), 201);
    expectStatus(await post(`/api/orders/${holdOrder.id}/cancel`, undefined, holder.token), 200);

    const orders = await waitForPromotion(a);
    expect(orders).toHaveLength(1);
    const promoted = orders[0];
    expect(promoted.status).toBe("pending");
    expect(promoted.event_id ?? event.id).toBe(event.id);
    expect(promoted.items).toEqual([expect.objectContaining({ ticket_type_id: tt.id, quantity: 1 })]);
    expect(holdSecondsOf(promoted)).toBeGreaterThan(0);
    expectError(await position(event.id, tt.id, a.token), 404, "not_found");
    expect((await position(event.id, tt.id, b.token)).body.position).toBe(1);
    expect(await ordersOf(b)).toHaveLength(0);
    // promoted user can pay their order
    expectStatus(await post(`/api/orders/${promoted.id}/pay`, { card_number: "4242424242424242" }, a.token), 200);
  });

  it("R123: released inventory stays off public sale while people are waiting", async () => {
    const { event, tt, holder, holdOrder } = await soldOutByPending(2);
    const a = await newUser();
    expectStatus(await join(event.id, tt.id, a.token), 201);
    expectStatus(await post(`/api/orders/${holdOrder.id}/cancel`, undefined, holder.token), 200);
    await waitForPromotion(a);
    // 2 units released, 1 promoted to a, the other goes public once the list is empty.
    expect((await ticketType(event.id, tt.id)).remaining).toBe(1);
    const stranger = await newUser();
    expectStatus(await createOrder(event.id, stranger.token, [line(tt.id, 1)]), 201);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(0);
  });

  it("R123: with people waiting, a released unit is not buyable by others", async () => {
    const { event, tt, holder, holdOrder } = await soldOutByPending(1);
    const [a, b] = [await newUser(), await newUser()];
    expectStatus(await join(event.id, tt.id, a.token), 201);
    expectStatus(await join(event.id, tt.id, b.token), 201);
    expectStatus(await post(`/api/orders/${holdOrder.id}/cancel`, undefined, holder.token), 200);
    await waitForPromotion(a);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(0);
    const stranger = await newUser();
    expectError(await createOrder(event.id, stranger.token, [line(tt.id, 1)]), 409, "sold_out");
  });

  it("R122: each released unit promotes one person", async () => {
    const { event, tt, holder, holdOrder } = await soldOutByPending(3);
    const users = [await newUser(), await newUser(), await newUser(), await newUser()];
    for (const u of users) expectStatus(await join(event.id, tt.id, u.token), 201);
    expectStatus(await post(`/api/orders/${holdOrder.id}/cancel`, undefined, holder.token), 200);
    for (const u of users.slice(0, 3)) {
      const orders = await waitForPromotion(u);
      expect(orders).toHaveLength(1);
      expect(orders[0].items[0].quantity).toBe(1);
    }
    expect(await ordersOf(users[3]!)).toHaveLength(0);
    expect((await position(event.id, tt.id, users[3]!.token)).body.position).toBe(1);
    expect((await ticketType(event.id, tt.id)).remaining).toBe(0);
  });

  it("R122: cancelling a promoted order promotes the next person", async () => {
    const { event, tt, holder, holdOrder } = await soldOutByPending(1);
    const [a, b] = [await newUser(), await newUser()];
    expectStatus(await join(event.id, tt.id, a.token), 201);
    expectStatus(await join(event.id, tt.id, b.token), 201);
    expectStatus(await post(`/api/orders/${holdOrder.id}/cancel`, undefined, holder.token), 200);
    const [promoted] = await waitForPromotion(a);
    expectStatus(await post(`/api/orders/${promoted.id}/cancel`, undefined, a.token), 200);
    const bOrders = await waitForPromotion(b);
    expect(bOrders).toHaveLength(1);
    expect(bOrders[0].status).toBe("pending");
    expectError(await position(event.id, tt.id, b.token), 404, "not_found");
  });

  it(
    "R120 R122: an expired hold promotes the first in line, and an expired promotion promotes the next",
    async () => {
      const { event, tt, holdOrder } = await soldOutByPending(1);
      const hold = holdSecondsOf(holdOrder);
      if (hold > 12) throw new Error(`ORDER_HOLD_SECONDS looks like ${Math.round(hold)}s; use the short test hold`);
      const [a, b] = [await newUser(), await newUser()];
      expectStatus(await join(event.id, tt.id, a.token), 201);
      expectStatus(await join(event.id, tt.id, b.token), 201);
      await sleep(hold * 1000 + 1000);
      const aOrders = await waitForPromotion(a, 5000);
      expect(aOrders).toHaveLength(1);
      expect(aOrders[0].status).toBe("pending");
      // a never pays: the promoted order expires and b is promoted.
      await sleep(holdSecondsOf(aOrders[0]) * 1000 + 1000);
      const bOrders = await waitForPromotion(b, 5000);
      expect(bOrders).toHaveLength(1);
      expect(bOrders[0].status).toBe("pending");
    },
    45_000,
  );

  it("R120: a refund promotes the first in line", async () => {
    const ctx = await publishedEvent({ quantity: 1, price_cents: 1000 });
    const buyer = await newUser();
    const paid = await buy(ctx.event.id, ctx.tt.id, 1, buyer.token);
    const a = await newUser();
    expectStatus(await join(ctx.event.id, ctx.tt.id, a.token), 201);
    const r = await refund(ctx.org.id, paid.order.id, [paid.tickets[0].id], ctx.owner.token);
    expectStatus(r, 201);
    const orders = await waitForPromotion(a);
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe("pending");
    expectError(await position(ctx.event.id, ctx.tt.id, a.token), 404, "not_found");
  });
});

describe("F9 free promotion", () => {
  it("R121: when the ticket type is free, the promoted order is paid instead", async () => {
    const ctx = await publishedEvent({ quantity: 1, price_cents: 0 });
    const holder = await newUser();
    const got = await createOrder(ctx.event.id, holder.token, [line(ctx.tt.id, 1)]);
    expectStatus(got, 201);
    expect(got.body.order.status).toBe("paid");
    const a = await newUser();
    expectStatus(await join(ctx.event.id, ctx.tt.id, a.token), 201);
    // Release the unit by refunding the free ticket (order is paid, so it is refundable).
    const r = await refund(ctx.org.id, got.body.order.id, [got.body.tickets[0].id], ctx.owner.token);
    expectStatus(r, 201);
    const orders = await waitForPromotion(a);
    expect(orders).toHaveLength(1);
    expect(orders[0].status).toBe("paid");
    const tickets = await get(`/api/me/tickets`, a.token);
    expectStatus(tickets, 200);
    expect(tickets.body.items).toHaveLength(1);
  });
});
