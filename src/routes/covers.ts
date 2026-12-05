import type { FastifyInstance } from "fastify";
import { eventGuard, stub } from "./stub.js";

/** F14: R136–R139 */
export async function coverRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "PUT", "/orgs/:orgId/events/:eventId/cover", "required", eventGuard(app.ctx.pool));
  stub(app, "GET", "/events/:eventId/cover", "none");
}
