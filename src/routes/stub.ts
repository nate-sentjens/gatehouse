import type { FastifyInstance, HTTPMethods } from "fastify";
import type { AuthMode } from "../context.js";
import { errors } from "../http/errors.js";

/**
 * Register a placeholder route that answers 501 in the spec's error shape.
 * Auth still runs first, so unauthenticated calls already get 401.
 * Each /slice replaces its stubs with real handlers.
 */
export function stub(app: FastifyInstance, method: HTTPMethods, url: string, auth: AuthMode): void {
  app.route({
    method,
    url,
    config: { auth },
    handler: async () => {
      throw errors.notImplemented();
    },
  });
}
