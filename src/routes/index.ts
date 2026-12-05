import type { FastifyInstance } from "fastify";
import { attendeeRoutes } from "./attendees.js";
import { authRoutes } from "./auth.js";
import { coverRoutes } from "./covers.js";
import { eventRoutes } from "./events.js";
import { healthRoutes } from "./health.js";
import { orderRoutes } from "./orders.js";
import { orgRoutes } from "./orgs.js";
import { promoRoutes } from "./promo.js";
import { refundRoutes } from "./refunds.js";
import { seatRoutes } from "./seats.js";
import { teamRoutes } from "./teams.js";
import { ticketRoutes } from "./tickets.js";
import { waitlistRoutes } from "./waitlist.js";
import { webhookRoutes } from "./webhooks.js";

/** Every route is under /api (R1). One module per feature area. */
export async function apiRoutes(app: FastifyInstance): Promise<void> {
  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(orgRoutes);
  await app.register(teamRoutes);
  await app.register(eventRoutes);
  await app.register(orderRoutes);
  await app.register(promoRoutes);
  await app.register(refundRoutes);
  await app.register(waitlistRoutes);
  await app.register(seatRoutes);
  await app.register(ticketRoutes);
  await app.register(attendeeRoutes);
  await app.register(coverRoutes);
  await app.register(webhookRoutes);
}
