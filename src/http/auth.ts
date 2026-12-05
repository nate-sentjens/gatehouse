import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthInfo } from "../context.js";
import { hashToken } from "../lib/tokens.js";
import { errors } from "./errors.js";

const BEARER = /^Bearer ([A-Za-z0-9_-]{20,128})$/;

/**
 * Authentication hook (R8, R31, R36). Runs in `onRequest`, before the body is
 * read, so 401 always wins over every other error (R13). Routes opt out with
 * `config: { auth: "none" }`; the default is `required`.
 */
export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest("auth", null);
  app.addHook("onRequest", async (req) => {
    const mode = req.routeOptions.config?.auth ?? "required";
    // Unmatched routes (404 handler) have no url; let the not-found handler answer.
    if (mode === "none" || req.routeOptions.url === undefined) return;
    req.auth = await authenticate(app, req.headers.authorization);
  });
}

async function authenticate(app: FastifyInstance, header: string | undefined): Promise<AuthInfo> {
  const match = header ? BEARER.exec(header) : null;
  if (!match?.[1]) throw errors.unauthenticated();
  const tokenHash = hashToken(match[1]);
  const { rows } = await app.ctx.pool.query<{ id: string; email: string; name: string }>(
    `SELECT u.id, u.email, u.name
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [tokenHash],
  );
  const user = rows[0];
  if (!user) throw errors.unauthenticated("Invalid or expired token");
  return { userId: user.id, email: user.email, name: user.name, tokenHash };
}

/** The caller on an authenticated route. */
export function caller(req: FastifyRequest): AuthInfo {
  if (!req.auth) throw errors.unauthenticated();
  return req.auth;
}
