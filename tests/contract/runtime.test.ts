// F1: runtime contract, error shape, precedence, pagination, malformed input.
// R1–R16, R157. Black box, written from SPEC.md only.
import { describe, expect, it } from "vitest";
import { api, APP_URL, expectError, get, post, uniq } from "./lib/client";
import {
  addMember,
  createOrder,
  expectIsoZ,
  expectStatus,
  newOrg,
  newUser,
  publishedEvent,
} from "./fixtures";

async function rawPost(path: string, body: string, contentType: string, token?: string) {
  const headers: Record<string, string> = { "content-type": contentType, accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(APP_URL + path, { method: "POST", headers, body });
  const text = await r.text();
  let parsed: any = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  return { status: r.status, headers: r.headers, body: parsed };
}

describe("F1 runtime contract", () => {
  it("R1: routes live under /api (no /api prefix → 404)", async () => {
    expectStatus(await get("/api/health"), 200);
    const res = await get("/health");
    expect(res.status).toBe(404);
  });

  it("R2: GET /api/health returns 200 {\"status\":\"ok\"} without auth", async () => {
    const res = await get("/api/health");
    expectStatus(res, 200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it.todo("R3: data persists across docker compose restart (not HTTP-testable; checked by restart/clean-clone)");

  it("R4: responses are application/json", async () => {
    const res = await post("/api/auth/register", {
      email: `${uniq("u")}@example.com`,
      password: "correct-horse-battery",
      name: "Json Check",
    });
    expectStatus(res, 201);
    expect(res.headers.get("content-type") ?? "").toMatch(/^application\/json/);
    const err = await get("/api/me");
    expect(err.headers.get("content-type") ?? "").toMatch(/^application\/json/);
  });

  it("R5: money fields are integer cents", async () => {
    const { event, tt, outsider } = await publishedEvent({ price_cents: 1999, quantity: 10 });
    expect(Number.isInteger(tt.price_cents)).toBe(true);
    expect(tt.price_cents).toBe(1999);
    const res = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 3 }]);
    expectStatus(res, 201);
    expect(res.body.order.total_cents).toBe(5997);
    expect(Number.isInteger(res.body.order.total_cents)).toBe(true);
  });

  it("R6: timestamps in responses are UTC ISO 8601 with Z", async () => {
    const { event, tt, outsider } = await publishedEvent();
    expectIsoZ(event.starts_at);
    expectIsoZ(event.ends_at);
    const res = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
    expectStatus(res, 201);
    expectIsoZ(res.body.order.expires_at);
  });

  it("R7: ids are opaque, non-sequential strings", async () => {
    const a = await newUser();
    const b = await newUser();
    for (const id of [a.user.id, b.user.id]) {
      expect(id).toBeTypeOf("string");
      expect(id).not.toMatch(/^\d+$/);
      expect(id.length).toBeGreaterThanOrEqual(16);
    }
    expect(a.user.id).not.toBe(b.user.id);
    const o1 = await newOrg(a.token);
    const o2 = await newOrg(a.token);
    expect(o1.id).not.toMatch(/^\d+$/);
    expect(o2.id).not.toMatch(/^\d+$/);
  });

  it("R8: tokens are sent as Authorization: Bearer <token>", async () => {
    const u = await newUser();
    expectStatus(await get("/api/me", u.token), 200);
    const raw = await api("GET", "/api/me", { headers: { authorization: u.token } });
    expectError(raw, 401, "unauthenticated");
    const basic = await api("GET", "/api/me", { headers: { authorization: `Basic ${u.token}` } });
    expectError(basic, 401, "unauthenticated");
  });

  it("R10: every non-2xx has {error:{code,message}}", async () => {
    const notFound = await get("/api/definitely-not-a-route");
    expectError(notFound, 404, "not_found");
    const unauth = await get("/api/me");
    expectError(unauth, 401, "unauthenticated");
    const bad = await post("/api/auth/register", {});
    expectError(bad, 400, "validation_error");
    expect(Object.keys(bad.body)).toEqual(["error"]);
  });

  it("R11: a 400 without a more specific code is validation_error", async () => {
    const res = await post("/api/auth/register", { email: "not-an-email", password: "short", name: "" });
    expectError(res, 400, "validation_error");
  });

  it("R12: cross-tenant access is 404, never 403", async () => {
    const a = await newUser();
    const b = await newUser();
    const orgA = await newOrg(a.token);
    await newOrg(b.token);
    expectError(await get(`/api/orgs/${orgA.id}`, b.token), 404, "not_found");
    expectError(await get(`/api/orgs/${orgA.id}/members`, b.token), 404, "not_found");
    expectError(await get(`/api/orgs/${orgA.id}/events`, b.token), 404, "not_found");
    expectError(await get(`/api/orgs/${orgA.id}/ledger`, b.token), 404, "not_found");
    expectError(
      await post(`/api/orgs/${orgA.id}/members`, { email: b.email, role: "staff" }, b.token),
      404,
      "not_found",
    );
  });

  it("R13: 401 beats everything (bad body, unknown resource)", async () => {
    const res = await rawPost("/api/orgs/00000000-0000-0000-0000-000000000000/members", "{bad", "application/json");
    expectError(res, 401, "unauthenticated");
  });

  it("R13: 404 beats 403 and 400 (non-member, invalid body)", async () => {
    const owner = await newUser();
    const other = await newUser();
    const org = await newOrg(owner.token);
    const res = await post(`/api/orgs/${org.id}/members`, { email: 12, role: "nope" }, other.token);
    expectError(res, 404, "not_found");
  });

  it("R13: 403 beats 400 (staff on an owner-only route, invalid body)", async () => {
    const owner = await newUser();
    const staff = await newUser();
    const org = await newOrg(owner.token);
    await addMember(org.id, owner.token, staff.email, "staff");
    const res = await post(`/api/orgs/${org.id}/members`, { email: 12, role: "nope" }, staff.token);
    expectError(res, 403, "forbidden");
  });

  it("R13: 400 beats 409 (invalid role for an existing member)", async () => {
    const owner = await newUser();
    const staff = await newUser();
    const org = await newOrg(owner.token);
    await addMember(org.id, owner.token, staff.email, "staff");
    const res = await post(`/api/orgs/${org.id}/members`, { email: staff.email, role: "admin" }, owner.token);
    expectError(res, 400, "validation_error");
  });

  it("R14: default limit 50, limit over 100 clamps to 100, shape {items,next_cursor}", async () => {
    const u = await newUser();
    for (let i = 0; i < 101; i += 20) {
      await Promise.all(
        Array.from({ length: Math.min(20, 101 - i) }, () => newOrg(u.token)),
      );
    }
    const def = await get("/api/orgs", u.token);
    expectStatus(def, 200);
    expect(Object.keys(def.body).sort()).toEqual(["items", "next_cursor"]);
    expect(def.body.items).toHaveLength(50);
    expect(def.body.next_cursor).toBeTypeOf("string");

    const big = await get("/api/orgs?limit=1000", u.token);
    expectStatus(big, 200);
    expect(big.body.items).toHaveLength(100);
    expect(big.body.next_cursor).toBeTypeOf("string");

    const rest = await get(`/api/orgs?limit=100&cursor=${encodeURIComponent(big.body.next_cursor)}`, u.token);
    expectStatus(rest, 200);
    expect(rest.body.items).toHaveLength(1);
    expect(rest.body.next_cursor).toBeNull();

    const ids = new Set([...big.body.items, ...rest.body.items].map((o: any) => o.id));
    expect(ids.size).toBe(101);
  });

  it("R14: next_cursor walks the list without gaps or repeats; null at the end", async () => {
    const u = await newUser();
    const created: string[] = [];
    for (let i = 0; i < 5; i++) created.push((await newOrg(u.token)).id);
    const p1 = await get("/api/orgs?limit=2", u.token);
    expectStatus(p1, 200);
    expect(p1.body.items).toHaveLength(2);
    const p2 = await get(`/api/orgs?limit=2&cursor=${encodeURIComponent(p1.body.next_cursor)}`, u.token);
    const p3 = await get(`/api/orgs?limit=2&cursor=${encodeURIComponent(p2.body.next_cursor)}`, u.token);
    expect(p3.body.items).toHaveLength(1);
    expect(p3.body.next_cursor).toBeNull();
    const seen = [...p1.body.items, ...p2.body.items, ...p3.body.items].map((o: any) => o.id);
    expect(seen).toEqual(created);
  });

  it("R15: list items come back oldest first", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    const members: string[] = [owner.user.id];
    for (let i = 0; i < 4; i++) {
      const m = await newUser();
      await addMember(org.id, owner.token, m.email, "staff");
      members.push(m.user.id);
    }
    const res = await get(`/api/orgs/${org.id}/members`, owner.token);
    expectStatus(res, 200);
    expect(res.body.items.map((m: any) => m.user.id)).toEqual(members);
  });

  it("R16: limit under 1 or non-integer returns 400", async () => {
    const u = await newUser();
    expectError(await get("/api/orgs?limit=0", u.token), 400, "validation_error");
    expectError(await get("/api/orgs?limit=-5", u.token), 400, "validation_error");
    expectError(await get("/api/orgs?limit=abc", u.token), 400, "validation_error");
    expectError(await get("/api/events?limit=0"), 400, "validation_error");
  });

  it("R16: a cursor the server didn't issue returns 400", async () => {
    const u = await newUser();
    for (let i = 0; i < 3; i++) await newOrg(u.token);
    expectError(await get("/api/orgs?cursor=garbage", u.token), 400, "validation_error");
    expectError(await get("/api/events?cursor=bm90LWEtY3Vyc29y"), 400, "validation_error");
    const p1 = await get("/api/orgs?limit=1", u.token);
    const c: string = p1.body.next_cursor;
    expect(c).toBeTypeOf("string");
    const last = c.slice(-1);
    const tampered = c.slice(0, -1) + (last === "A" ? "B" : "A");
    expectError(await get(`/api/orgs?cursor=${encodeURIComponent(tampered)}`, u.token), 400, "validation_error");
  });

  describe("R157: malformed input gets a 4xx, never a 500", () => {
    it("R157: invalid JSON → 400", async () => {
      const res = await rawPost("/api/auth/register", "{\"email\": ", "application/json");
      expectError(res, 400, "validation_error");
    });

    it("R157: wrong types → 400 validation_error", async () => {
      const res = await post("/api/auth/register", { email: 123, password: ["x"], name: { a: 1 } });
      expectError(res, 400, "validation_error");
    });

    it("R157: non-object JSON bodies → 400", async () => {
      for (const body of ["[]", "null", "42", "\"str\""]) {
        const res = await rawPost("/api/auth/register", body, "application/json");
        expectError(res, 400, "validation_error");
      }
    });

    it("R157: huge strings → 4xx", async () => {
      const res = await post("/api/auth/register", {
        email: `${"a".repeat(100_000)}@example.com`,
        password: "correct-horse-battery",
        name: "b".repeat(100_000),
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expectError(res, res.status);
    });

    it("R157: oversized body → 413 payload_too_large", async () => {
      const res = await post("/api/auth/register", { name: "x".repeat(2_000_000) });
      expectError(res, 413, "payload_too_large");
    });

    it("R157: unexpected fields → 400 (SPEC §4 decision)", async () => {
      const res = await post("/api/auth/register", {
        email: `${uniq("u")}@example.com`,
        password: "correct-horse-battery",
        name: "Extra",
        is_admin: true,
      });
      expectError(res, 400, "validation_error");
    });

    it("R157: wrong content type → 400", async () => {
      const res = await rawPost("/api/auth/register", "email=a@b.c", "text/plain");
      expectError(res, 400, "validation_error");
    });

    it("R157: odd ids and query strings never 500", async () => {
      const u = await newUser();
      const paths = [
        "/api/orgs/'%20OR%201=1--",
        "/api/orgs/%00",
        `/api/orgs/${"x".repeat(5000)}`,
        "/api/events/not-a-uuid",
        "/api/orders/../../etc/passwd",
        "/api/orgs?limit=1e309",
      ];
      for (const p of paths) {
        const res = await get(p, u.token);
        expect(res.status, p).toBeGreaterThanOrEqual(400);
        expect(res.status, p).toBeLessThan(500);
      }
      const injected = await get("/api/events?org=%27%3B--");
      expectStatus(injected, 200);
      expect(injected.body.items).toEqual([]);
    });
  });
});
