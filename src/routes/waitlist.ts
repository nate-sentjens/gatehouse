import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F9: R97, R116–R123 */
export async function waitlistRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/events/:eventId/ticket-types/:ttId/waitlist", "required");
  stub(app, "DELETE", "/events/:eventId/ticket-types/:ttId/waitlist", "required");
  stub(app, "GET", "/events/:eventId/ticket-types/:ttId/waitlist/me", "required");
}
