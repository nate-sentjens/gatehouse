import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F6: R74–R87, R98–R103 and F7: R88–R96 */
export async function orderRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/events/:eventId/orders", "required");
  stub(app, "POST", "/orders/:orderId/pay", "required");
  stub(app, "POST", "/orders/:orderId/cancel", "required");
  stub(app, "GET", "/orders/:orderId", "required");
  stub(app, "GET", "/me/orders", "required");
  stub(app, "GET", "/me/tickets", "required");
  stub(app, "GET", "/orgs/:orgId/orders", "required");
}
