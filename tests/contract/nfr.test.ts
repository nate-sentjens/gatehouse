// F15: non-functional checks that are observable over HTTP. R154, R155.
import { describe, expect, it } from "vitest";
import { get, post } from "./lib/client";
import { race } from "./lib/race";
import {
  CARD_OK,
  createOrder,
  expectStatus,
  newUser,
  newWebhook,
  orgWithRoles,
  pay,
  PASSWORD,
  publishedEvent,
} from "./fixtures";

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; res: T }> {
  const t0 = performance.now();
  const res = await fn();
  return { ms: performance.now() - t0, res };
}

describe("F15 non-functional", () => {
  // A light smoke, not the organisers' full load profile (see scripts/load.sh).
  it("R154: p95 under 500 ms for 50 concurrent public event list and detail reads", async () => {
    const { event } = await publishedEvent();
    // Warm up.
    await get("/api/events");
    await get(`/api/events/${event.id}`);
    const runs = await race(50, (i) =>
      timed(() => (i % 2 ? get("/api/events") : get(`/api/events/${event.id}`))),
    );
    for (const r of runs) expectStatus(r.res, 200);
    const value = p95(runs.map((r) => r.ms));
    expect(value, `p95=${value.toFixed(0)}ms`).toBeLessThan(500);
  });

  it("R154: p95 under 500 ms for 50 concurrent order creations", async () => {
    const { event, tt } = await publishedEvent({ quantity: 1000, max_per_order: 10 });
    const buyers = await Promise.all(Array.from({ length: 10 }, () => newUser()));
    const runs = await race(50, (i) =>
      timed(() => createOrder(event.id, buyers[i % 10]!.token, [{ ticket_type_id: tt.id, quantity: 1 }])),
    );
    for (const r of runs) expectStatus(r.res, 201);
    const value = p95(runs.map((r) => r.ms));
    expect(value, `p95=${value.toFixed(0)}ms`).toBeLessThan(500);
  });

  it("R155: auth responses expose the token only where issued, never the password", async () => {
    const u = await newUser();
    const login = await post("/api/auth/login", { email: u.email, password: PASSWORD });
    expectStatus(login, 200);
    for (const body of [login.body, (await get("/api/me", u.token)).body]) {
      const text = JSON.stringify(body);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toMatch(/password|hash/i);
    }
    const me = await get("/api/me", login.body.token);
    expect(JSON.stringify(me.body)).not.toContain(login.body.token);
  });

  it("R155: member lists and orders never carry secrets or the full card number", async () => {
    const { owner, outsider, org, event, tt } = await publishedEvent();
    const members = await get(`/api/orgs/${org.id}/members`, owner.token);
    expectStatus(members, 200);
    expect(JSON.stringify(members.body)).not.toMatch(/password|hash|token/i);

    const created = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const paid = await pay(created.body.order.id, outsider.token, CARD_OK);
    expectStatus(paid, 200);
    for (const res of [
      paid,
      await get(`/api/orders/${created.body.order.id}`, outsider.token),
      await get(`/api/orders/${created.body.order.id}`, owner.token),
      await get(`/api/orgs/${org.id}/orders`, owner.token),
      await get("/api/me/orders", outsider.token),
    ]) {
      expectStatus(res, 200);
      expect(JSON.stringify(res.body)).not.toContain(CARD_OK);
    }
  });

  it("R155: webhook secrets are shown only at creation", async () => {
    const { owner, org } = await orgWithRoles();
    const host = process.env.WEBHOOK_RECEIVER_HOST ?? "host.docker.internal";
    const { webhook, secret } = await newWebhook(org.id, owner.token, `http://${host}:9/hook`, ["order.paid"]);
    expect(secret).toBeTypeOf("string");
    expect(secret.length).toBeGreaterThan(0);
    expect(JSON.stringify(webhook)).not.toContain(secret);
    const list = await get(`/api/orgs/${org.id}/webhooks`, owner.token);
    expectStatus(list, 200);
    expect(list.body.items.map((w: any) => w.id)).toContain(webhook.id);
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(JSON.stringify(list.body)).not.toMatch(/"secret"/);
  });
});
