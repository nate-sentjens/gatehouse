// Shared black-box fixtures for the contract tests. HTTP only; written from SPEC.md.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";
import { api, APP_URL, get, post, type Res, uniq } from "./lib/client";

export const CARD_OK = "4242424242424242";
export const CARD_DECLINED = "4000000000000002";
export const PASSWORD = "correct-horse-battery";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const idemKey = () => uniq("idem");

/** R6: UTC ISO 8601 with a Z suffix. */
export const ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
export function expectIsoZ(v: unknown) {
  expect(v).toBeTypeOf("string");
  expect(v as string).toMatch(ISO_Z);
}
/** Same instant, whatever the fractional-second formatting. */
export function sameInstant(a: string, b: string) {
  expect(new Date(a).getTime()).toBe(new Date(b).getTime());
}

export function expectStatus(res: Res, status: number) {
  expect(res.status, `${res.status} ${JSON.stringify(res.body)}`).toBe(status);
}

export interface User {
  token: string;
  user: any;
  email: string;
  password: string;
  name: string;
}

export async function newUser(opts: { email?: string; name?: string } = {}): Promise<User> {
  const email = opts.email ?? `${uniq("u")}@example.com`;
  const name = opts.name ?? `User ${uniq("n")}`;
  const res = await post("/api/auth/register", { email, password: PASSWORD, name });
  expectStatus(res, 201);
  return { token: res.body.token, user: res.body.user, email, password: PASSWORD, name };
}

export async function newOrg(token: string, overrides: Record<string, unknown> = {}): Promise<any> {
  const slug = uniq("org").toLowerCase().replace(/_/g, "-").slice(0, 40);
  const res = await post("/api/orgs", { name: `Org ${slug}`, slug, ...overrides }, token);
  expectStatus(res, 201);
  return res.body.org;
}

export async function addMember(orgId: string, ownerToken: string, email: string, role: "owner" | "staff") {
  const res = await post(`/api/orgs/${orgId}/members`, { email, role }, ownerToken);
  expectStatus(res, 201);
  return res.body;
}

/** An org with an owner, a staff member and an unrelated outsider. */
export async function orgWithRoles() {
  const owner = await newUser();
  const staff = await newUser();
  const outsider = await newUser();
  const org = await newOrg(owner.token);
  await addMember(org.id, owner.token, staff.email, "staff");
  return { owner, staff, outsider, org };
}

export const EVENT_BODY = {
  title: "Launch night",
  description: "A test event",
  timezone: "America/Toronto",
  starts_at_local: "2027-06-01T19:00",
  ends_at_local: "2027-06-01T23:00",
};

export async function newEvent(orgId: string, token: string, overrides: Record<string, unknown> = {}) {
  const res = await post(`/api/orgs/${orgId}/events`, { ...EVENT_BODY, ...overrides }, token);
  expectStatus(res, 201);
  return res.body.event;
}

export async function newTicketType(
  orgId: string,
  eventId: string,
  token: string,
  overrides: Record<string, unknown> = {},
) {
  const res = await post(
    `/api/orgs/${orgId}/events/${eventId}/ticket-types`,
    { name: `GA ${uniq("tt")}`, price_cents: 2500, quantity: 100, ...overrides },
    token,
  );
  expectStatus(res, 201);
  return res.body.ticket_type;
}

export async function publish(orgId: string, eventId: string, token: string) {
  const res = await post(`/api/orgs/${orgId}/events/${eventId}/publish`, undefined, token);
  expectStatus(res, 200);
  return res.body.event;
}

/** A published event with one ticket type, plus owner/staff/outsider users. */
export async function publishedEvent(
  tt: Record<string, unknown> = {},
  event: Record<string, unknown> = {},
) {
  const roles = await orgWithRoles();
  const ev = await newEvent(roles.org.id, roles.owner.token, event);
  const ticketType = await newTicketType(roles.org.id, ev.id, roles.owner.token, tt);
  const published = await publish(roles.org.id, ev.id, roles.owner.token);
  return { ...roles, event: published, tt: ticketType };
}

export function createOrder(
  eventId: string,
  token: string,
  items: { ticket_type_id: string; quantity: number }[],
  key: string | null = idemKey(),
) {
  const headers: Record<string, string> = {};
  if (key !== null) headers["Idempotency-Key"] = key;
  return api("POST", `/api/events/${eventId}/orders`, { body: { items }, token, headers });
}

export function pay(orderId: string, token: string, card = CARD_OK) {
  return post(`/api/orders/${orderId}/pay`, { card_number: card }, token);
}

/** Create and pay an order; returns {order, tickets} of the paid order. */
export async function buy(eventId: string, ttId: string, quantity: number, token: string) {
  const created = await createOrder(eventId, token, [{ ticket_type_id: ttId, quantity }]);
  expectStatus(created, 201);
  if (created.body.order.status === "paid") return created.body;
  const paid = await pay(created.body.order.id, token);
  expectStatus(paid, 200);
  return paid.body;
}

export function refund(orgId: string, orderId: string, ticketIds: string[], token: string, key = idemKey()) {
  return api("POST", `/api/orgs/${orgId}/orders/${orderId}/refunds`, {
    body: { ticket_ids: ticketIds },
    token,
    headers: { "Idempotency-Key": key },
  });
}

export async function ticketType(eventId: string, ttId: string) {
  const res = await get(`/api/events/${eventId}`);
  expectStatus(res, 200);
  return res.body.ticket_types.find((t: any) => t.id === ttId);
}

/** Follow next_cursor to collect every item of a list. */
export async function listAll(path: string, token?: string, limit = 100): Promise<any[]> {
  const items: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 200; i++) {
    const sep = path.includes("?") ? "&" : "?";
    const url = `${path}${sep}limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const res = await get(url, token);
    expectStatus(res, 200);
    items.push(...res.body.items);
    cursor = res.body.next_cursor;
    if (!cursor) return items;
  }
  throw new Error("pagination did not terminate");
}

/**
 * Seconds a pending order holds inventory on the stack under test, read from
 * the API (expires_at − now). Expiry tests need a short hold: start the stack
 * with ORDER_HOLD_SECONDS from .harness/commands.env.
 */
export function holdSecondsOf(order: any): number {
  return Math.max(0, (new Date(order.expires_at).getTime() - Date.now()) / 1000);
}

export async function waitUntil<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  timeoutMs: number,
  stepMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = await fn();
  while (!ok(last) && Date.now() < deadline) {
    await sleep(stepMs);
    last = await fn();
  }
  return last;
}

// ---------------------------------------------------------------- uploads

export async function upload(
  method: "POST" | "PUT",
  path: string,
  token: string | undefined,
  file: { bytes: Uint8Array | string; filename: string; type?: string },
  field = "file",
): Promise<Res> {
  const form = new FormData();
  const data = typeof file.bytes === "string" ? new TextEncoder().encode(file.bytes) : file.bytes;
  form.append(field, new Blob([data as BlobPart], { type: file.type ?? "application/octet-stream" }), file.filename);
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(APP_URL + path, { method, headers, body: form });
  const text = await r.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON */
  }
  return { status: r.status, headers: r.headers, body };
}

/** Raw GET returning bytes (CSV export, cover image). */
export async function getRaw(path: string, token?: string) {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(APP_URL + path, { headers });
  return { status: r.status, headers: r.headers, bytes: new Uint8Array(await r.arrayBuffer()) };
}

/** Smallest valid PNG (1×1) and JPEG headers, for cover uploads. */
export const PNG_1PX = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
export const JPEG_MIN = Uint8Array.from(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
    "base64",
  ),
);

// ---------------------------------------------------------------- webhooks

export interface Received {
  headers: http.IncomingHttpHeaders;
  raw: string;
  json: any;
  at: number;
}

/**
 * Local HTTP receiver for webhook deliveries. The app reaches it at
 * WEBHOOK_RECEIVER_HOST (default host.docker.internal), which must be listed in
 * the app's WEBHOOK_ALLOWED_HOSTS. `respond(n)` picks the status for the n-th
 * request (1-based); default 200.
 */
export async function startReceiver(respond: (n: number, r: Received) => number = () => 200) {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let json: any = null;
      try {
        json = JSON.parse(raw);
      } catch {
        /* keep raw */
      }
      const r: Received = { headers: req.headers, raw, json, at: Date.now() };
      received.push(r);
      res.statusCode = respond(received.length, r);
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
  const port = (server.address() as AddressInfo).port;
  const host = process.env.WEBHOOK_RECEIVER_HOST ?? "host.docker.internal";
  return {
    url: `http://${host}:${port}/hook`,
    received,
    async waitFor(pred: (all: Received[]) => boolean, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (!pred(received) && Date.now() < deadline) await sleep(100);
      return received;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function newWebhook(orgId: string, token: string, url: string, events: string[]) {
  const res = await post(`/api/orgs/${orgId}/webhooks`, { url, events }, token);
  expectStatus(res, 201);
  return res.body as { webhook: any; secret: string };
}

// ---------------------------------------------------------------- teams (delta-1)

// delta-1: create a team (R159); parent omitted = root team (owner only).
export async function newTeam(orgId: string, token: string, parentTeamId?: string | null, name = uniq("team")) {
  const body: Record<string, unknown> = { name };
  if (parentTeamId !== undefined) body.parent_team_id = parentTeamId;
  const res = await post(`/api/orgs/${orgId}/teams`, body, token);
  expectStatus(res, 201);
  return res.body.team;
}

// delta-1: add a user to a team (R167).
export async function addTeamMember(
  orgId: string,
  teamId: string,
  token: string,
  userId: string,
  role: "lead" | "member",
) {
  const res = await post(`/api/orgs/${orgId}/teams/${teamId}/members`, { user_id: userId, role }, token);
  expectStatus(res, 201);
  return res.body;
}
