import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TicketRow } from "./orders.js";
import {
  backoffSeconds,
  isSuccess,
  payloadBody,
  sendOnce,
  signature,
  webhookTicketView,
} from "./webhooks.js";

const ticket: TicketRow = {
  id: "t1",
  order_id: "o1",
  ticket_type_id: "tt1",
  event_id: "e1",
  holder_email: "a@example.com",
  holder_name: null,
  code: "SECRET-CODE-123",
  status: "valid",
  price_paid_cents: 1000,
  fee_cents: 0,
  tax_cents: 0,
  refunded_cents: null,
  checked_in_at: null,
  created_at: new Date("2026-01-01T00:00:00Z"),
} as TicketRow;

describe("R146, R240: payloads never carry ticket codes", () => {
  it("webhookTicketView drops `code` and keeps the rest", () => {
    const v = webhookTicketView(ticket);
    expect(v).not.toHaveProperty("code");
    expect(v.id).toBe("t1");
    expect(
      JSON.stringify(
        payloadBody({
          id: "x",
          type: "ticket.checked_in",
          created_at: new Date(),
          data: { ticket: v },
        }),
      ),
    ).not.toContain("SECRET-CODE-123");
  });
});

describe("R145, R147: body and signature", () => {
  it("body has exactly id, type, created_at, data", () => {
    const body = JSON.parse(
      payloadBody({
        id: "x",
        type: "order.paid",
        created_at: new Date("2026-01-01T00:00:00Z"),
        data: {},
      }),
    );
    expect(Object.keys(body).sort()).toEqual(["created_at", "data", "id", "type"]);
    expect(body.created_at).toBe("2026-01-01T00:00:00.000Z");
  });

  it("signs `timestamp.raw_body` with HMAC-SHA256", () => {
    const expected = createHmac("sha256", "s").update("1700000000.{}").digest("hex");
    expect(signature("s", 1700000000, "{}")).toBe(`sha256=${expected}`);
  });
});

describe("R149: retry policy", () => {
  it("backoff doubles from the base", () => {
    expect([1, 2, 3, 4].map((a) => backoffSeconds(1, a))).toEqual([1, 2, 4, 8]);
    expect(backoffSeconds(2, 1)).toBe(2);
  });
  it("only 2xx is success", () => {
    expect(isSuccess(200)).toBe(true);
    expect(isSuccess(204)).toBe(true);
    for (const s of [null, 199, 302, 400, 500]) expect(isSuccess(s)).toBe(false);
  });
});

describe("R149, R152: sendOnce", () => {
  let server: http.Server;
  let base = "";
  const paths: string[] = [];
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      paths.push(req.url ?? "");
      req.resume();
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/elsewhere" }).end();
      } else if (req.url === "/slow") {
        setTimeout(() => res.writeHead(200).end(), 6000);
      } else res.writeHead(200).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });
  const allowed = { allowedHosts: ["localhost"], resolve: async () => ["127.0.0.1"] };

  it("records a redirect as a failure and never follows it", async () => {
    expect(await sendOnce(`${base}/redirect`, "{}", {}, allowed)).toEqual({ status: 302 });
    expect(paths.filter((p) => p === "/elsewhere")).toHaveLength(0);
  });

  it("no response within 5 s is a failure with a null status", async () => {
    const r = await sendOnce(`${base}/slow`, "{}", {}, allowed);
    expect(r.status).toBeNull();
  }, 10_000);

  it("a DNS lookup that hangs counts against the 5 s budget", async () => {
    const t0 = Date.now();
    const r = await sendOnce(
      `${base}/ok`,
      "{}",
      {},
      { allowedHosts: [], resolve: () => new Promise(() => {}) },
    );
    expect(r.status).toBeNull();
    expect(Date.now() - t0).toBeLessThan(5500);
  }, 10_000);

  it("refuses a blocked address without connecting", async () => {
    const before = paths.length;
    const r = await sendOnce(
      `${base}/ok`,
      "{}",
      {},
      { allowedHosts: [], resolve: async () => ["127.0.0.1"] },
    );
    expect(r.status).toBeNull();
    expect(paths.length).toBe(before);
  });
});
