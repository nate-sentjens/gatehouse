import type { FastifyInstance } from "fastify";
import { stub } from "./stub.js";

/** F2: R29–R38 */
export async function authRoutes(app: FastifyInstance): Promise<void> {
  stub(app, "POST", "/auth/register", "none");
  stub(app, "POST", "/auth/login", "none");
  stub(app, "POST", "/auth/logout", "required");
  stub(app, "GET", "/me", "required");
}
