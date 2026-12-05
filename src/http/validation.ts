import type { ZodType } from "zod";
import { errors, zodIssues } from "./errors.js";

/**
 * Sentinel body for requests whose body could not be parsed as JSON, or that
 * used a content type the route doesn't accept. Parsing never throws: the
 * handler reports it as 400 *after* auth and resource checks, so the spec's
 * precedence (401, 404, 403, 400, 409; R13) holds.
 */
export const UNPARSEABLE_BODY = Symbol("unparseable-body");

/**
 * Sentinel for a JSON body with U+0000 in any string or key (raw or as
 * `\u0000`). Postgres rejects NUL in every text column, so letting it through
 * would turn into a 500 (R157). Reported as 400 by `parseBody`, like
 * UNPARSEABLE_BODY.
 */
export const NUL_IN_BODY = Symbol("nul-in-body");

/**
 * True if any string or object key in a parsed JSON value contains U+0000.
 * Iterative (explicit stack): JSON.parse accepts very deep nesting, and a
 * recursive walk would overflow the call stack into a 500 (security review).
 */
export function containsNul(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (typeof v === "string") {
      if (v.includes("\u0000")) return true;
    } else if (Array.isArray(v)) {
      for (const x of v) stack.push(x);
    } else if (v !== null && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (k.includes("\u0000")) return true;
        stack.push(x);
      }
    }
  }
  return false;
}

/**
 * Validate a request body against a strict schema. Call this only after the
 * caller is authenticated and the target resource is loaded and authorised.
 */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  if (body === UNPARSEABLE_BODY) throw errors.validation("Request body must be valid JSON");
  if (body === NUL_IN_BODY) {
    throw errors.validation("Request body must not contain the NUL character (U+0000)");
  }
  const result = schema.safeParse(body ?? {});
  if (!result.success) throw errors.validation("Invalid input", zodIssues(result.error));
  return result.data;
}

/** Validate query parameters (non-strict: unknown params are ignored). */
export function parseQuery<T>(schema: ZodType<T>, query: unknown): T {
  const result = schema.safeParse(query ?? {});
  if (!result.success) throw errors.validation("Invalid query parameters", zodIssues(result.error));
  return result.data;
}
