import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createPool, type Pool } from "./db/pool.js";
import { ERROR_CODES } from "./http/errors.js";

/**
 * docs/openapi.yaml must match the build: every registered route is
 * documented, every documented route is registered (or listed in PENDING),
 * every $ref resolves, and `x-error-codes` is exactly src/http/errors.ts.
 * Field shapes are not compared (HARNESS.md); Redocly lints the schema.
 */

/**
 * Documented from SPEC.md but not registered yet. Each feature's slice
 * removes its own entries; /ship requires this to be empty.
 */
const PENDING = new Set<string>([
  // F22 seat map
  "GET /api/events/{eventId}/ticket-types/{ttId}/seats",
  // F23 transfers
  "POST /api/tickets/{ticketId}/transfer",
  "GET /api/tickets/{ticketId}",
]);

const METHODS = ["get", "put", "post", "delete", "patch", "options", "head", "trace"];

type Doc = Record<string, unknown> & {
  paths?: Record<string, Record<string, unknown>>;
  "x-error-codes"?: unknown;
};

const raw = readFileSync(fileURLToPath(new URL("../docs/openapi.yaml", import.meta.url)), "utf8");
const doc = parse(raw) as Doc;

let app: FastifyInstance;
let pool: Pool;
const registered = new Set<string>();

beforeAll(async () => {
  const config = loadConfig({ DATABASE_URL: "postgres://unused@127.0.0.1:1/unused" });
  pool = createPool(config.databaseUrl);
  app = await buildApp(
    { config, pool },
    {
      logger: false,
      onRoute: (route) => {
        const methods = Array.isArray(route.method) ? route.method : [route.method];
        const path = route.url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
        for (const m of methods) if (m !== "HEAD") registered.add(`${m} ${path}`);
      },
    },
  );
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

function documented(): Set<string> {
  const out = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const m of Object.keys(item)) {
      if (METHODS.includes(m)) out.add(`${m.toUpperCase()} ${path}`);
    }
  }
  return out;
}

/** Every `$ref` in the document, with where it was found. */
function refs(node: unknown, at = "#", out: [string, string][] = []): [string, string][] {
  if (Array.isArray(node)) node.forEach((v, i) => refs(v, `${at}/${i}`, out));
  else if (node && typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      if (k === "$ref" && typeof v === "string") out.push([at, v]);
      else refs(v, `${at}/${k}`, out);
    }
  }
  return out;
}

function resolves(ref: string): boolean {
  if (!ref.startsWith("#/")) return false;
  let node: unknown = doc;
  for (const part of ref.slice(2).split("/")) {
    const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!node || typeof node !== "object" || !(key in node)) return false;
    node = (node as Record<string, unknown>)[key];
  }
  return true;
}

describe("docs/openapi.yaml matches the build", () => {
  it("parses as an OpenAPI 3.1 document", () => {
    expect(doc.openapi).toMatch(/^3\.1\./);
    expect(Object.keys(doc.paths ?? {}).length).toBeGreaterThan(0);
  });

  it("documents every registered route", () => {
    const docs = documented();
    expect([...registered].filter((r) => !docs.has(r)).sort()).toEqual([]);
  });

  it("registers every documented route, except PENDING ones", () => {
    const missing = [...documented()].filter((r) => !registered.has(r) && !PENDING.has(r));
    expect(missing.sort()).toEqual([]);
  });

  it("PENDING lists only documented routes that aren't registered yet", () => {
    const docs = documented();
    const stale = [...PENDING].filter((r) => registered.has(r) || !docs.has(r));
    expect(stale.sort()).toEqual([]);
  });

  it("every $ref resolves", () => {
    const broken = refs(doc).filter(([, ref]) => !resolves(ref));
    expect(broken).toEqual([]);
  });

  it("x-error-codes is exactly the codes in src/http/errors.ts", () => {
    const codes = new Set<string>(Object.values(ERROR_CODES).flat());
    const listed = doc["x-error-codes"];
    expect(Array.isArray(listed)).toBe(true);
    expect([...new Set(listed as string[])].sort()).toEqual([...codes].sort());
    expect((listed as string[]).length).toBe(new Set(listed as string[]).size);
  });
});
