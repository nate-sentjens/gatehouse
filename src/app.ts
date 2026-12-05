import multipart from "@fastify/multipart";
import Fastify, {
  type FastifyInstance,
  type FastifyServerOptions,
  type RouteOptions,
} from "fastify";
import type { AppContext } from "./context.js";
import { registerAuth } from "./http/auth.js";
import { registerIdParamGuard } from "./http/params.js";
import { errors, toErrorResponse, RETRY_AFTER_SECONDS } from "./http/errors.js";
import { containsNul, NUL_IN_BODY, UNPARSEABLE_BODY } from "./http/validation.js";
import { apiRoutes } from "./routes/index.js";
import { configureWaitlist } from "./lib/waitlist.js";

/** JSON request bodies above this are 413 `payload_too_large`. */
export const JSON_BODY_LIMIT = 1_048_576;
/** Largest upload any route accepts (cover images, R137); routes enforce their own limit. */
export const MAX_UPLOAD_BYTES = 5_242_880;

export interface BuildOptions {
  logger?: FastifyServerOptions["logger"];
  /** Called for every route as it is registered (src/openapi.test.ts lists them). */
  onRoute?: (route: RouteOptions) => void;
}

/** Structured JSON logs; credentials are redacted (R155). Bodies are never logged. */
export function loggerOptions(level: string): FastifyServerOptions["logger"] {
  return {
    level,
    redact: {
      paths: ["req.headers.authorization", "req.headers.cookie", 'req.headers["idempotency-key"]'],
      censor: "[redacted]",
    },
  };
}

export async function buildApp(ctx: AppContext, opts: BuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? loggerOptions(ctx.config.logLevel),
    bodyLimit: JSON_BODY_LIMIT,
    // Opaque ids in logs are fine; don't trust client-supplied request ids.
    requestIdHeader: false,
    routerOptions: { ignoreTrailingSlash: false, caseSensitive: true, maxParamLength: 200 },
  });

  app.decorate("ctx", ctx);
  configureWaitlist({ holdSeconds: ctx.config.orderHoldSeconds });

  // Body parsing never throws on bad input: handlers report it as 400 after
  // auth and resource checks (R13). Oversized bodies are still 413.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = typeof body === "string" ? body : body.toString("utf8");
    if (text.trim() === "") return done(null, undefined);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return done(null, UNPARSEABLE_BODY);
    }
    // R157: NUL can't be stored in Postgres text; reject it as a bad body.
    done(null, containsNul(parsed) ? NUL_IN_BODY : parsed);
  });
  app.addContentTypeParser("*", { parseAs: "buffer" }, (_req, _body, done) => {
    done(null, UNPARSEABLE_BODY);
  });
  await app.register(multipart, {
    limits: { fileSize: MAX_UPLOAD_BYTES + 1, files: 1, fields: 10, parts: 20, fieldSize: 1024 },
  });

  registerAuth(app);
  registerIdParamGuard(app);

  app.setErrorHandler((err, req, reply) => {
    const { status, body } = toErrorResponse(err);
    if (status === 503) {
      req.log.warn({ err }, "overloaded");
      void reply.header("retry-after", String(RETRY_AFTER_SECONDS));
    } else if (status >= 500 && status !== 501) req.log.error({ err }, "request failed");
    void reply.status(status).send(body);
  });
  app.setNotFoundHandler((_req, reply) => {
    const { status, body } = toErrorResponse(errors.notFound("Route not found"));
    void reply.status(status).send(body);
  });

  if (opts.onRoute) app.addHook("onRoute", opts.onRoute);
  await app.register(apiRoutes, { prefix: "/api" });
  return app;
}
