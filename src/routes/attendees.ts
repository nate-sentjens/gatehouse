import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F10: R124–R128 (check-in, attendees) and F13: R129–R135 (CSV) */
export async function attendeeRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/orgs/:orgId/events/:eventId/check-in", "required");
  stub(app, "GET", "/orgs/:orgId/events/:eventId/attendees", "required");
  stub(app, "POST", "/orgs/:orgId/events/:eventId/attendees/import", "required");
  stub(app, "GET", "/orgs/:orgId/events/:eventId/attendees.csv", "required");
}
