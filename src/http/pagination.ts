import { createHmac, timingSafeEqual } from "node:crypto";
import { errors } from "./errors.js";

/** R14 */
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

export interface PageParams {
  limit: number;
  /** Return rows with `seq` strictly greater than this (oldest first, R15). */
  afterSeq: number;
}

export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

function sign(payload: string, key: Buffer): string {
  return createHmac("sha256", key).update(payload).digest("base64url").slice(0, 22);
}

/**
 * Cursors are `base64url(JSON{s: scope, q: seq}).hmac`. The scope binds a cursor
 * to one list (e.g. `org-events:<orgId>`), so a cursor from another list, or
 * one the server didn't issue, is rejected with 400 (R16).
 */
export function encodeCursor(seq: number, scope: string, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify({ s: scope, q: seq })).toString("base64url");
  return `${payload}.${sign(payload, key)}`;
}

export function decodeCursor(cursor: string, scope: string, key: Buffer): number {
  const invalid = () => errors.validation("Invalid cursor");
  const [payload, mac, extra] = cursor.split(".");
  if (!payload || !mac || extra !== undefined || cursor.length > 512) throw invalid();
  const expected = Buffer.from(sign(payload, key));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  const { s, q } = (parsed ?? {}) as { s?: unknown; q?: unknown };
  if (s !== scope || typeof q !== "number" || !Number.isSafeInteger(q) || q < 0) throw invalid();
  return q;
}

/**
 * Parse `?limit=` and `?cursor=` (R14, R16): default 50, over 100 clamps to
 * 100, under 1 or non-integer is 400, a foreign cursor is 400.
 */
export function parsePageParams(
  query: Record<string, unknown> | undefined,
  scope: string,
  key: Buffer,
): PageParams {
  const rawLimit = query?.limit;
  const rawCursor = query?.cursor;
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== "string" || !/^-?\d{1,15}$/.test(rawLimit.trim())) {
      throw errors.validation("limit must be an integer", [
        { path: "limit", message: "must be an integer" },
      ]);
    }
    limit = Number(rawLimit.trim());
    if (limit < 1) {
      throw errors.validation("limit must be at least 1", [
        { path: "limit", message: "must be >= 1" },
      ]);
    }
    limit = Math.min(limit, MAX_LIMIT);
  }
  let afterSeq = 0;
  if (rawCursor !== undefined) {
    if (typeof rawCursor !== "string" || rawCursor === "")
      throw errors.validation("Invalid cursor");
    afterSeq = decodeCursor(rawCursor, scope, key);
  }
  return { limit, afterSeq };
}

/**
 * Build a page from rows fetched with `LIMIT limit + 1`, ordered by seq ascending.
 * The extra row only signals that a next page exists.
 */
export function toPage<R extends { seq: number }, T>(
  rows: R[],
  params: PageParams,
  scope: string,
  key: Buffer,
  map: (row: R) => T,
): Page<T> {
  const hasMore = rows.length > params.limit;
  const pageRows = hasMore ? rows.slice(0, params.limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map(map),
    next_cursor: hasMore && last ? encodeCursor(last.seq, scope, key) : null,
  };
}
