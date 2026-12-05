// F2: register, login, logout, tokens, login rate limit. R29–R38.
import { describe, expect, it } from "vitest";
import { api, expectError, get, post, uniq } from "./lib/client";
import { race, byStatus } from "./lib/race";
import { expectStatus, newUser, PASSWORD } from "./fixtures";

const email = () => `${uniq("a")}@example.com`;
const reg = (body: Record<string, unknown>) => post("/api/auth/register", body);
const login = (e: string, p: string) => post("/api/auth/login", { email: e, password: p });

/** R38/R155: user objects never carry secrets. */
function expectCleanUser(user: any) {
  expect(user).toBeTypeOf("object");
  for (const k of Object.keys(user)) expect(k).not.toMatch(/password|hash|token|secret/i);
  expect(JSON.stringify(user)).not.toContain(PASSWORD);
}

describe("F2 auth", () => {
  it("R29: register returns 201 {user, token}", async () => {
    const e = email();
    const res = await reg({ email: e, password: PASSWORD, name: "Ada Lovelace" });
    expectStatus(res, 201);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(res.body.token).toBeTypeOf("string");
    expect(res.body.token.length).toBeGreaterThan(0);
    expect(res.body.user.id).toBeTypeOf("string");
    expect(res.body.user.email.toLowerCase()).toBe(e.toLowerCase());
    expect(res.body.user.name).toBe("Ada Lovelace");
  });

  it("R29: register validates each required field", async () => {
    const ok = { email: email(), password: PASSWORD, name: "N" };
    for (const missing of ["email", "password", "name"]) {
      const body: Record<string, unknown> = { ...ok };
      delete body[missing];
      expectError(await reg(body), 400, "validation_error");
    }
    expectError(await reg({ ...ok, email: 42 }), 400, "validation_error");
    expectError(await reg({ ...ok, name: 42 }), 400, "validation_error");
    expectError(await reg({ ...ok, password: 1234567890123 }), 400, "validation_error");
    expectError(await reg({ ...ok, email: "no-at-sign" }), 400, "validation_error");
    expectError(await reg({ ...ok, name: "" }), 400, "validation_error");
    expectError(await reg({ ...ok, name: "n".repeat(5000) }), 400, "validation_error");
    expectError(await reg({ ...ok, email: `${"e".repeat(300)}@example.com` }), 400, "validation_error");
  });

  it("R30: login returns 200 {user, token} and the token works", async () => {
    const u = await newUser();
    const res = await login(u.email, PASSWORD);
    expectStatus(res, 200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(res.body.user.id).toBe(u.user.id);
    const me = await get("/api/me", res.body.token);
    expectStatus(me, 200);
    expect(me.body.user.id).toBe(u.user.id);
  });

  it("R30: login validates input shape", async () => {
    expectError(await post("/api/auth/login", {}), 400, "validation_error");
    expectError(await post("/api/auth/login", { email: 1, password: 2 }), 400, "validation_error");
  });

  it("R31: logout returns 204 and that token is then rejected with 401", async () => {
    const u = await newUser();
    const second = await login(u.email, PASSWORD);
    expectStatus(second, 200);
    const out = await post("/api/auth/logout", undefined, u.token);
    expect(out.status).toBe(204);
    expectError(await get("/api/me", u.token), 401, "unauthenticated");
    expectError(await post("/api/auth/logout", undefined, u.token), 401, "unauthenticated");
    // Only the presented token is revoked (SPEC §4).
    expectStatus(await get("/api/me", second.body.token), 200);
  });

  it("R31: logout without a token is 401", async () => {
    expectError(await post("/api/auth/logout"), 401, "unauthenticated");
  });

  it("R32: GET /api/me returns 200 {user}", async () => {
    const u = await newUser({ name: "Grace Hopper" });
    const res = await get("/api/me", u.token);
    expectStatus(res, 200);
    expect(Object.keys(res.body)).toEqual(["user"]);
    expect(res.body.user).toMatchObject({ id: u.user.id, name: "Grace Hopper" });
    expect(res.body.user.email.toLowerCase()).toBe(u.email.toLowerCase());
  });

  it("R32: GET /api/me without or with a bad token is 401", async () => {
    expectError(await get("/api/me"), 401, "unauthenticated");
    expectError(await get("/api/me", "not-a-real-token"), 401, "unauthenticated");
    expectError(await get("/api/me", "A".repeat(43)), 401, "unauthenticated");
  });

  it("R33: password must be 10 to 1,024 characters", async () => {
    expectError(await reg({ email: email(), password: "123456789", name: "N" }), 400, "validation_error");
    expectStatus(await reg({ email: email(), password: "1234567890", name: "N" }), 201);
    const longPw = "p".repeat(1024);
    const e = email();
    expectStatus(await reg({ email: e, password: longPw, name: "N" }), 201);
    expectStatus(await login(e, longPw), 200);
    expectError(await reg({ email: email(), password: "p".repeat(1025), name: "N" }), 400, "validation_error");
  });

  it("R34: duplicate email is 409 email_taken, case-insensitively", async () => {
    const u = await newUser();
    expectError(await reg({ email: u.email, password: PASSWORD, name: "Dup" }), 409, "email_taken");
    expectError(
      await reg({ email: u.email.toUpperCase(), password: PASSWORD, name: "Dup" }),
      409,
      "email_taken",
    );
  });

  it("R34: login matches email case-insensitively", async () => {
    const u = await newUser();
    expectStatus(await login(u.email.toUpperCase(), PASSWORD), 200);
  });

  it("R34: concurrent registrations of one email create exactly one user", async () => {
    const e = email();
    const res = await race(15, (i) =>
      reg({ email: i % 2 ? e : e.toUpperCase(), password: PASSWORD, name: `R${i}` }),
    );
    const counts = byStatus(res);
    expect(counts[201], JSON.stringify(counts)).toBe(1);
    expect(counts[409], JSON.stringify(counts)).toBe(14);
    for (const r of res) if (r.status === 409) expectError(r, 409, "email_taken");
  });

  it("R35: login failure is 401 unauthenticated with the same message for unknown and known emails", async () => {
    const u = await newUser();
    const wrongPw = await login(u.email, "wrong-password-123");
    const unknown = await login(`${uniq("nobody")}@example.com`, "wrong-password-123");
    expectError(wrongPw, 401, "unauthenticated");
    expectError(unknown, 401, "unauthenticated");
    expect(wrongPw.body.error.message).toBe(unknown.body.error.message);
  });

  // R36: token expiry after 24 h can't be exercised black-box in a test run;
  // we check that unknown/garbage/forged tokens are rejected with 401.
  it("R36: unknown or malformed tokens are rejected with 401", async () => {
    for (const t of ["x", "Bearer", "a.b.c", "0".repeat(64), "%00%00", "A".repeat(500)]) {
      const res = await api("GET", "/api/me", { headers: { authorization: `Bearer ${t}` } });
      expectError(res, 401, "unauthenticated");
    }
  });

  it("R37: more than 10 failed logins in 60 s → 429 rate_limited, even with the right password", async () => {
    const u = await newUser();
    for (let i = 0; i < 10; i++) {
      expectError(await login(u.email, `wrong-password-${i}`), 401, "unauthenticated");
    }
    expectError(await login(u.email, PASSWORD), 429, "rate_limited");
    expectError(await login(u.email.toUpperCase(), PASSWORD), 429, "rate_limited");
    // Other emails are unaffected.
    const other = await newUser();
    expectStatus(await login(other.email, PASSWORD), 200);
  });

  it("R37: the lockout is per email and also applies to unknown emails", async () => {
    const ghost = `${uniq("ghost")}@example.com`;
    const res = await race(12, () => login(ghost, "wrong-password-x"));
    expect(res.filter((r) => r.status >= 500)).toHaveLength(0);
    expectError(await login(ghost, "wrong-password-x"), 429, "rate_limited");
  });

  it("R38: user objects never include password hashes or tokens", async () => {
    const e = email();
    const r = await reg({ email: e, password: PASSWORD, name: "Clean" });
    expectStatus(r, 201);
    expectCleanUser(r.body.user);
    const l = await login(e, PASSWORD);
    expectCleanUser(l.body.user);
    const me = await get("/api/me", l.body.token);
    expectCleanUser(me.body.user);
    expect(JSON.stringify(me.body)).not.toContain(l.body.token);
  });
});
