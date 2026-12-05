import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F11: R140–R153 */
export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/orgs/:orgId/webhooks", "required");
  stub(app, "GET", "/orgs/:orgId/webhooks", "required");
  stub(app, "DELETE", "/orgs/:orgId/webhooks/:webhookId", "required");
  stub(app, "GET", "/orgs/:orgId/webhooks/:webhookId/deliveries", "required");
}
