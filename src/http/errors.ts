import { ZodError } from "zod";

/** R11: the only error codes the API may return, by status. */
export const ERROR_CODES = {
  400: [
    "validation_error",
    "invalid_local_time",
    "invalid_card",
    "max_per_order_exceeded",
    "unsupported_media_type",
    "team_too_deep",
    "team_cycle",
    // delta-2 (F21)
    "invalid_promo_code",
  ],
  401: ["unauthenticated"],
  402: ["payment_declined"],
  403: ["forbidden"],
  404: ["not_found"],
  409: [
    "email_taken",
    "slug_taken",
    "already_member",
    "last_owner",
    "no_ticket_types",
    "event_cancelled",
    "quantity_below_sold",
    "sold_out",
    "sales_closed",
    "idempotency_conflict",
    "invalid_order_state",
    "already_refunded",
    "ticket_checked_in",
    "not_sold_out",
    "already_on_waitlist",
    "already_checked_in",
    "ticket_void",
    "team_not_empty",
    // delta-2 (F21)
    "promo_code_taken",
    "promo_code_exhausted",
    "promo_code_already_used",
    "max_redemptions_below_used",
    // delta-2 (F23)
    "transfer_closed",
    "seat_unavailable",
    "transfer_limit_reached",
  ],
  413: ["payload_too_large"],
  429: ["rate_limited"],
  // Not in the spec: used only by skeleton stubs, unexpected failures and overload (D21).
  500: ["internal_error"],
  501: ["not_implemented"],
  503: ["service_unavailable"],
} as const;

type CodesByStatus = typeof ERROR_CODES;
export type ErrorStatus = keyof CodesByStatus;
export type ErrorCode = CodesByStatus[ErrorStatus][number];
export type ConflictCode = CodesByStatus[409][number];
export type BadRequestCode = CodesByStatus[400][number];

/** R10: `{"error": {"code", "message"}}`, plus optional field details on 400s. */
export interface ErrorBody {
  error: { code: ErrorCode; message: string; details?: FieldIssue[] };
}

export interface FieldIssue {
  path: string;
  message: string;
}

/** An expected failure that maps straight onto the spec's error shape. */
export class AppError extends Error {
  constructor(
    readonly status: ErrorStatus,
    readonly code: ErrorCode,
    message: string,
    readonly details?: FieldIssue[],
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const errors = {
  validation: (message = "Invalid input", details?: FieldIssue[]) =>
    new AppError(400, "validation_error", message, details),
  badRequest: (code: BadRequestCode, message: string) => new AppError(400, code, message),
  unauthenticated: (message = "Authentication required") =>
    new AppError(401, "unauthenticated", message),
  paymentDeclined: () => new AppError(402, "payment_declined", "Payment was declined"),
  forbidden: (message = "You are not allowed to perform this action") =>
    new AppError(403, "forbidden", message),
  notFound: (message = "Resource not found") => new AppError(404, "not_found", message),
  conflict: (code: ConflictCode, message: string) => new AppError(409, code, message),
  payloadTooLarge: (message = "Request is too large") =>
    new AppError(413, "payload_too_large", message),
  rateLimited: (message = "Too many requests; try again later") =>
    new AppError(429, "rate_limited", message),
  notImplemented: () => new AppError(501, "not_implemented", "Not implemented yet"),
  unavailable: () => new AppError(503, "service_unavailable", "The service is busy; retry shortly"),
};

/** Seconds a 503 asks the client to wait (Retry-After header). */
export const RETRY_AFTER_SECONDS = 1;

/**
 * D21: overload, not a bug. node-postgres reports a full pool (no connection
 * within `connectionTimeoutMillis`) with these messages; Postgres reports a
 * statement over `statement_timeout` as 57014 and a full server as 53300.
 */
const POOL_TIMEOUT_MESSAGES = new Set([
  "timeout exceeded when trying to connect",
  "Connection terminated due to connection timeout",
]);
export function isOverload(err: unknown): boolean {
  if (err instanceof Error && POOL_TIMEOUT_MESSAGES.has(err.message)) return true;
  const code = (err as { code?: unknown } | null)?.code;
  return code === "57014" || code === "53300";
}

export function zodIssues(err: ZodError): FieldIssue[] {
  return err.issues.map((i) => ({
    path: i.path.map(String).join(".") || "(body)",
    message: i.message,
  }));
}

/**
 * Postgres errors (node-postgres `DatabaseError`): a five-character SQLSTATE in
 * `code`, plus `severity`. Duck-typed so this module doesn't depend on `pg`.
 */
interface PgError {
  code: string;
  severity: string;
  constraint?: unknown;
}

function isPgError(err: unknown): err is PgError {
  const e = err as { code?: unknown; severity?: unknown } | null;
  return (
    typeof e === "object" &&
    e !== null &&
    typeof e.code === "string" &&
    /^[0-9A-Z]{5}$/.test(e.code) &&
    typeof e.severity === "string"
  );
}

/** Known constraints and the spec's 409 code each one means (D19). */
const CONSTRAINT_CONFLICTS: Record<string, ConflictCode> = {
  users_email_lower_key: "email_taken",
  orgs_slug_key: "slug_taken",
  memberships_pkey: "already_member",
  ticket_types_no_oversell: "sold_out",
  idempotency_keys_pkey: "idempotency_conflict",
  refund_tickets_ticket_id_key: "already_refunded",
  ledger_one_payment_per_order: "invalid_order_state",
  waitlist_entries_pkey: "already_on_waitlist",
  // delta-1 (D30): handlers check these first; the FKs are the backstop.
  team_members_pkey: "already_member",
  events_team_fk: "team_not_empty",
  teams_parent_fk: "team_not_empty",
  // delta-2 (D33): handlers check these first; the constraints are the backstop.
  promo_codes_event_code_key: "promo_code_taken",
  promo_codes_within_max: "promo_code_exhausted",
  promo_redemptions_one_per_user: "promo_code_already_used",
};

/** Constraint-violation SQLSTATEs: unique, foreign key, check, exclusion. */
const CONSTRAINT_STATES = new Set(["23505", "23503", "23514", "23P01"]);

/**
 * Backstop for database errors a handler didn't translate (D19). Invalid
 * values (class 22: bad uuid/number/date text, string too long, out of range)
 * are 400 `validation_error`. Constraint violations are 409, with the code of
 * the named constraint, else `invalid_order_state` ("conflicts with the
 * current state"). Anything else stays a 500. No SQL detail is returned.
 */
export function pgErrorToAppError(err: PgError): AppError | null {
  if (err.code.startsWith("22")) return errors.validation("Invalid value");
  // SPEC §4 row 607 (D19): a duplicate seat label is a bad body, not a conflict.
  if (err.constraint === "seats_label_key") {
    return errors.validation("Seat labels must be unique within a ticket type (ignoring case)");
  }
  if (CONSTRAINT_STATES.has(err.code)) {
    const name = typeof err.constraint === "string" ? err.constraint : "";
    const code = CONSTRAINT_CONFLICTS[name] ?? "invalid_order_state";
    return errors.conflict(code, "The request conflicts with the current state");
  }
  return null;
}

/** Fastify/framework errors carry `code` (FST_*) and `statusCode`. */
interface FrameworkError {
  code?: unknown;
  statusCode?: unknown;
}

/**
 * Map any thrown value onto a status and spec-shaped body. Never leaks stack
 * traces, SQL errors or framework internals (CLAUDE.md security baseline).
 */
export function toErrorResponse(err: unknown): { status: number; body: ErrorBody } {
  if (err instanceof AppError) {
    const body: ErrorBody = { error: { code: err.code, message: err.message } };
    if (err.details && err.details.length > 0) body.error.details = err.details;
    return { status: err.status, body };
  }
  if (err instanceof ZodError) {
    return toErrorResponse(errors.validation("Invalid input", zodIssues(err)));
  }

  if (isOverload(err)) return toErrorResponse(errors.unavailable());
  if (isPgError(err)) {
    const mapped = pgErrorToAppError(err);
    if (mapped) return toErrorResponse(mapped);
    return {
      status: 500,
      body: { error: { code: "internal_error", message: "Internal server error" } },
    };
  }

  const fw = (err ?? {}) as FrameworkError;
  const code = typeof fw.code === "string" ? fw.code : "";
  const statusCode = typeof fw.statusCode === "number" ? fw.statusCode : 500;

  if (
    code === "FST_ERR_CTP_BODY_TOO_LARGE" ||
    code === "FST_REQ_FILE_TOO_LARGE" ||
    statusCode === 413
  ) {
    return toErrorResponse(errors.payloadTooLarge());
  }
  if (statusCode === 404) return toErrorResponse(errors.notFound());
  if (statusCode === 429) return toErrorResponse(errors.rateLimited());
  if (statusCode >= 400 && statusCode < 500) {
    // Bad JSON, unsupported content type, malformed multipart, bad URL encoding, …
    return toErrorResponse(errors.validation("Malformed request"));
  }
  return {
    status: 500,
    body: { error: { code: "internal_error", message: "Internal server error" } },
  };
}
