import type { FastifyInstance } from "fastify";

/** R2: `GET /api/health` → 200 {"status":"ok"} once the app (and its DB) is ready. */
export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", { config: { auth: "none" } }, async (_req, reply) => {
    try {
      await app.ctx.pool.query("SELECT 1");
    } catch {
      return reply
        .status(503)
        .send({ error: { code: "internal_error", message: "Database unavailable" } });
    }
    return { status: "ok" };
  });
}
