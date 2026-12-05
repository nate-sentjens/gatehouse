import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool, type Pool } from "./db/pool.js";

// No database needed: every request here is answered before a query runs.
let app: FastifyInstance;
let pool: Pool;

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL: "postgres://unused@127.0.0.1:1/unused" });
  pool = createPool(config.databaseUrl);
  app = await buildApp({ config, pool }, { logger: false });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("app wiring", () => {
  it("R10: unknown routes are 404 not_found in the error shape", async () => {
    const res = await app.inject({ method: "GET", url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: { code: "not_found", message: expect.any(String) } });
  });

  it("R8/R13: authenticated routes reject a missing token with 401 before reading the body", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/orgs",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
  });

  it("R8: a malformed Authorization header is 401", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/me",
      headers: { authorization: "Basic abc" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("public routes skip auth (stubs answer 501 until implemented)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/events/00000000-0000-4000-8000-000000000000/cover",
    });
    expect(res.statusCode).toBe(501);
    expect(res.json().error.code).toBe("not_implemented");
  });

  it("R11: oversized JSON bodies are 413 payload_too_large", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/register",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ name: "x".repeat(1_100_000) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe("payload_too_large");
  });
});
