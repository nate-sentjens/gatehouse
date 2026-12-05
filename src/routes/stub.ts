import type { FastifyInstance, FastifyRequest, HTTPMethods } from "fastify";
import type { AuthMode } from "../context.js";
import type { Queryable } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { visibleOrgEvent } from "../lib/access.js";
import { errors } from "../http/errors.js";

/**
 * Register a placeholder route that answers 501 in the spec's error shape.
 * Auth still runs first, so unauthenticated calls already get 401.
 * Each /slice replaces its stubs with real handlers.
 */
export function stub(
  app: FastifyInstance,
  method: HTTPMethods,
  url: string,
  auth: AuthMode,
  guard?: (req: FastifyRequest) => Promise<unknown>,
): void {
  app.route({
    method,
    url,
    config: { auth },
    handler: async (req) => {
      // delta-1 (R176): event routes check access first, so a hidden event is
      // already 404 before its feature is built.
      if (guard) await guard(req);
      throw errors.notImplemented();
    },
  });
}

/** R176: a stub guard that 404s non-members and events hidden from the caller. */
export function eventGuard(pool: Queryable) {
  return async (req: FastifyRequest) => {
    const { orgId, eventId } = req.params as { orgId: string; eventId: string };
    await visibleOrgEvent(pool, orgId, caller(req).userId, eventId);
  };
}
