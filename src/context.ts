import type { Config } from "./config.js";
import type { Pool } from "./db/pool.js";

/** Shared dependencies, available to every route as `app.ctx`. */
export interface AppContext {
  config: Config;
  pool: Pool;
}

/** The authenticated caller, set by the auth hook (src/http/auth.ts). */
export interface AuthInfo {
  userId: string;
  email: string;
  name: string;
  /** SHA-256 of the bearer token; logout revokes exactly this one (R31). */
  tokenHash: Buffer;
}

/** `required`: 401 without a valid token. `none`: public route, header ignored. */
export type AuthMode = "required" | "none";

declare module "fastify" {
  interface FastifyInstance {
    ctx: AppContext;
  }
  interface FastifyRequest {
    auth: AuthInfo | null;
  }
  interface FastifyContextConfig {
    auth?: AuthMode;
  }
}
