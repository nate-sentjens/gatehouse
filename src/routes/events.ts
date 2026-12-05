import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F4: R28, R48–R62 and F5: R63–R68 (ticket types). Cancel cascade is F12. */
export async function eventRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/orgs/:orgId/events", "required");
  stub(app, "GET", "/orgs/:orgId/events", "required");
  stub(app, "GET", "/orgs/:orgId/events/:eventId", "required");
  stub(app, "PATCH", "/orgs/:orgId/events/:eventId", "required");
  stub(app, "POST", "/orgs/:orgId/events/:eventId/publish", "required");
  stub(app, "POST", "/orgs/:orgId/events/:eventId/cancel", "required");
  stub(app, "POST", "/orgs/:orgId/events/:eventId/ticket-types", "required");
  stub(app, "PATCH", "/orgs/:orgId/events/:eventId/ticket-types/:ttId", "required");
  stub(app, "GET", "/events", "none");
  stub(app, "GET", "/events/:eventId", "none");
}
