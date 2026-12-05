import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F8: R104–R115 */
export async function refundRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/orgs/:orgId/orders/:orderId/refunds", "required");
  stub(app, "GET", "/orgs/:orgId/ledger", "required");
}
