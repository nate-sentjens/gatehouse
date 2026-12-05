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
 * Validate a request body against a strict schema. Call this only after the
 * caller is authenticated and the target resource is loaded and authorised.
 */
export function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  if (body === UNPARSEABLE_BODY) throw errors.validation("Request body must be valid JSON");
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
