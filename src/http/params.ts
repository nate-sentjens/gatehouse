import type { FastifyInstance } from "fastify";
import { UUID_RE } from "../schemas/common.js";
import { errors } from "./errors.js";

/** Path params that name a resource: `orgId`, `eventId`, `ttId`, `userId`, … */
const ID_PARAM = /Id$/;

/** The path params of a request that aren't UUIDs (so can't name any resource). */
export function malformedIdParams(params: unknown): string[] {
  if (params === null || typeof params !== "object") return [];
  return Object.entries(params as Record<string, unknown>)
    .filter(([k, v]) => ID_PARAM.test(k) && (typeof v !== "string" || !UUID_RE.test(v)))
    .map(([k]) => k);
}

/**
 * R7, R12, R157: a path id that isn't a UUID is 404 `not_found`, never a 500
 * from Postgres' uuid cast. Registered after the auth hook, so 401 still wins
 * (R13); it runs before the body is used, and 404 precedes 403 and 400.
 */
export function registerIdParamGuard(app: FastifyInstance): void {
  app.addHook("onRequest", async (req) => {
    if (req.routeOptions.url === undefined) return;
    if (malformedIdParams(req.params).length > 0) throw errors.notFound();
  });
}
