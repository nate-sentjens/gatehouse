import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F3: R17–R27, R39–R47 */
export async function orgRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/orgs", "required");
  stub(app, "GET", "/orgs", "required");
  stub(app, "GET", "/orgs/:orgId", "required");
  stub(app, "GET", "/orgs/:orgId/members", "required");
  stub(app, "POST", "/orgs/:orgId/members", "required");
  stub(app, "PATCH", "/orgs/:orgId/members/:userId", "required");
  stub(app, "DELETE", "/orgs/:orgId/members/:userId", "required");
}
