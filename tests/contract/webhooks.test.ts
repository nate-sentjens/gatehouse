// F11: webhooks (R140–R153). Black box, written from SPEC.md.
// The stack must run with WEBHOOK_ALLOWED_HOSTS including the receiver host
// (WEBHOOK_RECEIVER_HOST, default host.docker.internal) and a short
// WEBHOOK_RETRY_BASE_SECONDS (1) — see .harness/commands.env.
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { race } from "./lib/race";
import { del, expectError, get, post } from "./lib/client";
import {
  buy,
  createOrder,
  expectIsoZ,
  expectStatus,
  newUser,
  newWebhook,
  pay,
  publishedEvent,
  refund,
  sleep,
  startReceiver,
} from "./fixtures";

type Receiver = Awaited<ReturnType<typeof startReceiver>>;
const open: { close: () => Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((r) => r.close()));
});
async function receiver(respond?: Parameters<typeof startReceiver>[0]): Promise<Receiver> {
  const r = await startReceiver(respond);
  open.push(r);
  return r;
}

/** Receiver with full control over the response (headers, delays). Records request paths. */
async function customReceiver(
  handle: (n: number, req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>,
) {
  const hits: { path: string; raw: string; at: number }[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      hits.push({ path: req.url ?? "", raw: Buffer.concat(chunks).toString("utf8"), at: Date.now() });
      void handle(hits.length, req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const port = (server.address() as AddressInfo).port;
  const host = process.env.WEBHOOK_RECEIVER_HOST ?? "host.docker.internal";
  const r = {
    base: `http://${host}:${port}`,
    url: `http://${host}:${port}/hook`,
    hits,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
  open.push(r);
  return r;
}

async function until(pred: () => boolean | Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (!(await pred()) && Date.now() < deadline) await sleep(100);
}

function verifySignature(secret: string, headers: http.IncomingHttpHeaders, raw: string) {
  const ts = headers["x-gatehouse-timestamp"];
  const sig = headers["x-gatehouse-signature"];
  expect(ts).toMatch(/^\d+$/);
  expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(120);
  expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);
  const expected = createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
  expect(sig).toBe(`sha256=${expected}`);
}

const hooksPath = (orgId: string) => `/api/orgs/${orgId}/webhooks`;

describe("F11 webhook registration", () => {
  it("R140 R141: create returns 201 {webhook, secret}; the list omits secrets", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const res = await post(hooksPath(s.org.id), { url: r.url, events: ["order.paid", "order.refunded"] }, s.owner.token);
    expectStatus(res, 201);
    expect(res.body.secret).toBeTypeOf("string");
    expect(res.body.secret.length).toBeGreaterThanOrEqual(16);
    expect(res.body.webhook.id).toBeTypeOf("string");
    expect(res.body.webhook.url).toBe(r.url);
    expect(res.body.webhook.events.sort()).toEqual(["order.paid", "order.refunded"]);
    expect(JSON.stringify(res.body.webhook)).not.toContain(res.body.secret);

    const list = await get(hooksPath(s.org.id), s.owner.token);
    expectStatus(list, 200);
    expect(list.body.next_cursor).toBeNull();
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].id).toBe(res.body.webhook.id);
    expect(JSON.stringify(list.body)).not.toContain(res.body.secret);
    expect(list.body.items[0]).not.toHaveProperty("secret");
  });

  it("R144: all five event types are accepted", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const events = ["order.paid", "order.refunded", "ticket.checked_in", "waitlist.promoted", "event.cancelled"];
    expectStatus(await post(hooksPath(s.org.id), { url: r.url, events }, s.owner.token), 201);
  });

  it("R144: unknown event type, empty events or missing fields return 400", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    for (const body of [
      { url: r.url, events: ["order.created"] },
      { url: r.url, events: [] },
      { url: r.url },
      { events: ["order.paid"] },
      { url: 42, events: ["order.paid"] },
    ]) {
      expectError(await post(hooksPath(s.org.id), body, s.owner.token), 400);
    }
  });

  it("R151: only http and https URLs are accepted", async () => {
    const s = await publishedEvent();
    for (const url of ["ftp://example.com/hook", "file:///etc/passwd", "gopher://example.com/", "not a url"]) {
      expectError(await post(hooksPath(s.org.id), { url, events: ["order.paid"] }, s.owner.token), 400);
    }
  });

  it("R152: loopback, private, link-local and metadata addresses are rejected with 400", async () => {
    const s = await publishedEvent();
    for (const url of [
      "http://127.0.0.1/hook",
      "http://localhost/hook",
      "http://10.0.0.5/hook",
      "http://192.168.1.10/hook",
      "http://172.16.0.1/hook",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/hook",
      "https://0.0.0.0/hook",
    ]) {
      const res = await post(hooksPath(s.org.id), { url, events: ["order.paid"] }, s.owner.token);
      expectError(res, 400);
    }
  });

  it("R152: a host that doesn't resolve is accepted at registration (SPEC §4)", async () => {
    const s = await publishedEvent();
    const res = await post(
      hooksPath(s.org.id),
      { url: "http://does-not-exist.invalid/hook", events: ["order.paid"] },
      s.owner.token,
    );
    expectStatus(res, 201);
  });

  it("R153: hosts in WEBHOOK_ALLOWED_HOSTS are exempt, matched ignoring case", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const upper = r.url.replace(/\/\/([^:/]+)/, (_m, h: string) => `//${h.toUpperCase()}`);
    expectStatus(await post(hooksPath(s.org.id), { url: upper, events: ["order.paid"] }, s.owner.token), 201);
  });

  it("R142: delete returns 204 and removes the webhook", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    expectStatus(await del(`${hooksPath(s.org.id)}/${webhook.id}`, s.owner.token), 204);
    const list = await get(hooksPath(s.org.id), s.owner.token);
    expect(list.body.items).toHaveLength(0);
    expectError(await del(`${hooksPath(s.org.id)}/${webhook.id}`, s.owner.token), 404, "not_found");
  });

  it("R140 R141 R142 R143 R23: staff gets 403, outsiders 404, no token 401", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const body = { url: r.url, events: ["order.paid"] };
    expectError(await post(hooksPath(s.org.id), body, s.staff.token), 403, "forbidden");
    expectError(await get(hooksPath(s.org.id), s.staff.token), 403, "forbidden");
    expectError(await del(`${hooksPath(s.org.id)}/${webhook.id}`, s.staff.token), 403, "forbidden");
    expectError(await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.staff.token), 403, "forbidden");
    expectError(await post(hooksPath(s.org.id), body, s.outsider.token), 404, "not_found");
    expectError(await get(hooksPath(s.org.id), s.outsider.token), 404, "not_found");
    expectError(await del(`${hooksPath(s.org.id)}/${webhook.id}`, s.outsider.token), 404, "not_found");
    expectError(await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.outsider.token), 404, "not_found");
    expectError(await post(hooksPath(s.org.id), body), 401, "unauthenticated");
  });
});

describe("F11 webhook delivery", () => {
  it("R145 R146 R147: order.paid is POSTed as signed JSON {id, type, created_at, data.order}", async () => {
    const s = await publishedEvent({ price_cents: 1500 });
    const r = await receiver();
    const { secret } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 2, buyer.token);

    await r.waitFor((all) => all.length >= 1, 10_000);
    expect(r.received).toHaveLength(1);
    const d = r.received[0]!;
    expect(String(d.headers["content-type"])).toContain("application/json");
    expect(Object.keys(d.json).sort()).toEqual(["created_at", "data", "id", "type"]);
    expect(d.json.type).toBe("order.paid");
    expect(d.json.id).toBeTypeOf("string");
    expectIsoZ(d.json.created_at);
    expect(d.json.data.order.id).toBe(paid.order.id);
    expect(d.json.data.order.status).toBe("paid");
    expect(d.json.data.order.total_cents).toBe(3000);
    verifySignature(secret, d.headers, d.raw);
    for (const t of paid.tickets) expect(d.raw).not.toContain(t.code);
  });

  it("R146: ticket.checked_in payload never contains the ticket code", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const { secret } = await newWebhook(s.org.id, s.owner.token, r.url, ["ticket.checked_in"]);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const code = paid.tickets[0].code;
    expectStatus(await post(`/api/orgs/${s.org.id}/events/${s.event.id}/check-in`, { code }, s.staff.token), 200);

    await r.waitFor((all) => all.length >= 1, 10_000);
    const d = r.received[0]!;
    expect(d.json.type).toBe("ticket.checked_in");
    expect(d.raw).not.toContain(code);
    expect(JSON.stringify(d.json.data)).toContain(paid.tickets[0].id);
    verifySignature(secret, d.headers, d.raw);
  });

  it("R144 R111: order.refunded fires on refunds; webhooks only get subscribed types", async () => {
    const s = await publishedEvent({ price_cents: 1000 });
    const refundsOnly = await receiver();
    await newWebhook(s.org.id, s.owner.token, refundsOnly.url, ["order.refunded"]);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    await sleep(2000);
    expect(refundsOnly.received).toHaveLength(0); // order.paid not subscribed

    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token), 201);
    await refundsOnly.waitFor((all) => all.length >= 1, 10_000);
    expect(refundsOnly.received).toHaveLength(1);
    expect(refundsOnly.received[0]!.json.type).toBe("order.refunded");
    expect(refundsOnly.received[0]!.json.data.order.id).toBe(paid.order.id);
  });

  it("R149 R145 R143: failures are retried with backoff and the same id; deliveries list each attempt", async () => {
    const s = await publishedEvent();
    const r = await receiver((n) => (n <= 2 ? 500 : 200));
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);

    await r.waitFor((all) => all.length >= 3, 20_000);
    await sleep(2500); // a 4th attempt would show up within the next backoff window
    expect(r.received).toHaveLength(3);
    const ids = new Set(r.received.map((d) => d.json.id));
    expect(ids.size).toBe(1);
    // base 1 s: wait 1 s after attempt 1, 2 s after attempt 2 (generous slack below).
    const [a, b, c] = r.received.map((d) => d.at);
    expect(b! - a!).toBeGreaterThanOrEqual(800);
    expect(c! - b!).toBeGreaterThanOrEqual(1800);

    const deliveries = await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.owner.token);
    expectStatus(deliveries, 200);
    expect(deliveries.body.items.map((x: any) => x.status_code)).toEqual([500, 500, 200]);
    for (const x of deliveries.body.items) expectIsoZ(x.created_at);
  }, 45_000);

  it("R149: stops after 5 attempts in total", async () => {
    const s = await publishedEvent();
    const r = await receiver(() => 503);
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    // 1 + 2 + 4 + 8 = 15 s of backoff with base 1 s.
    await r.waitFor((all) => all.length >= 5, 30_000);
    await sleep(3000);
    expect(r.received).toHaveLength(5);
    expect(new Set(r.received.map((d) => d.json.id)).size).toBe(1);
    const deliveries = await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.owner.token);
    expect(deliveries.body.items).toHaveLength(5);
  }, 45_000);

  it("R149: a redirect is a failure and is never followed", async () => {
    const s = await publishedEvent();
    const r = await customReceiver((n, _req, res) => {
      if (n === 1) {
        res.statusCode = 302;
        res.setHeader("location", `${r.base}/redirected`);
      } else res.statusCode = 200;
      res.end();
    });
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await until(() => r.hits.length >= 2, 15_000);
    await sleep(500);
    expect(r.hits.map((h) => h.path)).toEqual(["/hook", "/hook"]);
    const deliveries = await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.owner.token);
    expect(deliveries.body.items.map((x: any) => x.status_code)).toEqual([302, 200]);
  }, 30_000);

  it("R149: no response within 5 seconds is a failure and is retried", async () => {
    const s = await publishedEvent();
    const r = await customReceiver(async (n, _req, res) => {
      if (n === 1) await sleep(7000);
      res.statusCode = 200;
      res.end();
    });
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await until(() => r.hits.length >= 2, 20_000);
    expect(r.hits).toHaveLength(2);
    expect(JSON.parse(r.hits[0]!.raw).id).toBe(JSON.parse(r.hits[1]!.raw).id);
    await until(async () => {
      const d = await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.owner.token);
      return d.body.items?.length >= 2;
    }, 5000);
    const deliveries = await get(`${hooksPath(s.org.id)}/${webhook.id}/deliveries`, s.owner.token);
    expect(deliveries.body.items[0].status_code).toBeNull();
    expect(deliveries.body.items[1].status_code).toBe(200);
  }, 40_000);

  it("R148: a slow receiver never slows down the triggering request", async () => {
    const s = await publishedEvent();
    const r = await customReceiver(async (_n, _req, res) => {
      await sleep(4000);
      res.statusCode = 200;
      res.end();
    });
    await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    const created = await createOrder(s.event.id, buyer.token, [{ ticket_type_id: s.tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const t0 = Date.now();
    const paid = await pay(created.body.order.id, buyer.token);
    const elapsed = Date.now() - t0;
    expectStatus(paid, 200);
    expect(elapsed).toBeLessThan(2000);
  }, 20_000);

  it("R148: a failing receiver never fails the triggering request", async () => {
    const s = await publishedEvent();
    const r = await receiver(() => 500);
    await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expect(paid.order.status).toBe("paid");
  });

  it("R150: concurrent actions produce exactly one logical delivery each", async () => {
    const s = await publishedEvent({ quantity: 100 });
    const r = await receiver();
    await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyers = await Promise.all(Array.from({ length: 10 }, () => newUser()));
    const results = await race(10, (i) => buy(s.event.id, s.tt.id, 1, buyers[i]!.token));
    const orderIds = results.filter((b: any) => b?.order?.status === "paid").map((b: any) => b.order.id);
    expect(orderIds).toHaveLength(10);

    await r.waitFor((all) => all.length >= 10, 15_000);
    await sleep(2000);
    expect(r.received).toHaveLength(10);
    expect(new Set(r.received.map((d) => d.json.id)).size).toBe(10);
    expect(new Set(r.received.map((d) => d.json.data.order.id))).toEqual(new Set(orderIds));
  }, 30_000);

  it("R150: each subscribed webhook gets its own delivery", async () => {
    const s = await publishedEvent();
    const r1 = await receiver();
    const r2 = await receiver();
    await newWebhook(s.org.id, s.owner.token, r1.url, ["order.paid"]);
    await newWebhook(s.org.id, s.owner.token, r2.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await r1.waitFor((a) => a.length >= 1, 10_000);
    await r2.waitFor((a) => a.length >= 1, 10_000);
    await sleep(1000);
    expect(r1.received).toHaveLength(1);
    expect(r2.received).toHaveLength(1);
  });

  it("R142: a deleted webhook gets no further deliveries", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    expectStatus(await del(`${hooksPath(s.org.id)}/${webhook.id}`, s.owner.token), 204);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await sleep(2500);
    expect(r.received).toHaveLength(0);
  });

  it("R12: webhooks only receive their own org's events", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const r = await receiver();
    await newWebhook(a.org.id, a.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(b.event.id, b.tt.id, 1, buyer.token);
    await sleep(2000);
    expect(r.received).toHaveLength(0);
  });

  it("R143: deliveries list is paginated, oldest first, with status_code and created_at", async () => {
    const s = await publishedEvent();
    const r = await receiver();
    const { webhook } = await newWebhook(s.org.id, s.owner.token, r.url, ["order.paid"]);
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await buy(s.event.id, s.tt.id, 1, buyer.token);
    await r.waitFor((a) => a.length >= 2, 10_000);
    const path = `${hooksPath(s.org.id)}/${webhook.id}/deliveries`;
    await until(async () => (await get(path, s.owner.token)).body.items?.length >= 2, 5000);
    const p1 = await get(`${path}?limit=1`, s.owner.token);
    expectStatus(p1, 200);
    expect(p1.body.items).toHaveLength(1);
    expect(p1.body.items[0].status_code).toBe(200);
    expectIsoZ(p1.body.items[0].created_at);
    expect(p1.body.next_cursor).toBeTypeOf("string");
    const p2 = await get(`${path}?limit=1&cursor=${encodeURIComponent(p1.body.next_cursor)}`, s.owner.token);
    expectStatus(p2, 200);
    expect(p2.body.items).toHaveLength(1);
    expect(new Date(p2.body.items[0].created_at).getTime()).toBeGreaterThanOrEqual(
      new Date(p1.body.items[0].created_at).getTime(),
    );
  });

  it("R143: deliveries of another org's webhook are 404", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const r = await receiver();
    const { webhook } = await newWebhook(a.org.id, a.owner.token, r.url, ["order.paid"]);
    expectError(await get(`${hooksPath(b.org.id)}/${webhook.id}/deliveries`, b.owner.token), 404, "not_found");
    expectError(await del(`${hooksPath(b.org.id)}/${webhook.id}`, b.owner.token), 404, "not_found");
  });
});
