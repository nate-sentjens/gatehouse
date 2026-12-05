import type { Queryable, Tx } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { idempotencyKey } from "../schemas/common.js";

/**
 * Idempotency-Key handling for order creation and refunds (R83–R87, R110; D7).
 * Keys are scoped per (user, operation) and remembered for 48 h. Only 2xx
 * responses are stored, in the same transaction as the work, so a failed
 * request leaves its key unused.
 */
export type IdempotentOperation = "order_create" | "refund";

export interface StoredResponse {
  status: number;
  body: unknown;
}

/** R83: 1–255 printable ASCII characters, else 400 validation_error. */
export function parseIdempotencyKey(header: unknown): string {
  const result = idempotencyKey.safeParse(header);
  if (!result.success) {
    throw errors.validation("Idempotency-Key header must be 1 to 255 printable ASCII characters", [
      { path: "Idempotency-Key", message: "required, 1-255 printable ASCII" },
    ]);
  }
  return result.data;
}

/** True when `header` is a well-formed key (for the early-replay check). */
export function isIdempotencyKey(header: unknown): header is string {
  return idempotencyKey.safeParse(header).success;
}

/**
 * R84 (SPEC §4 "Which responses are stored for replay"): a completed response
 * under (user, operation, key) with this exact fingerprint, if any. Callers
 * check this before the resource checks, so a retry replays verbatim even if
 * the resource has changed since.
 */
export async function completedResponse(
  db: Queryable,
  userId: string,
  operation: IdempotentOperation,
  key: string,
  fingerprint: string,
): Promise<StoredResponse | null> {
  const { rows } = await db.query<{ response_status: number; response_body: unknown }>(
    `SELECT response_status, response_body FROM idempotency_keys
      WHERE user_id = $1 AND operation = $2 AND key = $3 AND fingerprint = $4
        AND response_status IS NOT NULL AND created_at >= now() - interval '48 hours'`,
    [userId, operation, key, fingerprint],
  );
  const row = rows[0];
  return row ? { status: row.response_status, body: row.response_body } : null;
}

/**
 * R84–R87: claim the key inside the work's transaction. A concurrent
 * duplicate waits on the primary key, then either sees the committed row or,
 * if the first rolled back, claims it itself. Returns null when this request
 * owns the key and should do the work. Returns the stored response when the
 * same request already completed. Throws 409 `idempotency_conflict` when the
 * key was used with a different request. Keys older than 48 h are reclaimed.
 */
export async function claimKey(
  tx: Tx,
  userId: string,
  operation: IdempotentOperation,
  key: string,
  fingerprint: string,
): Promise<StoredResponse | null> {
  const claimed = await tx.query(
    `INSERT INTO idempotency_keys (user_id, operation, key, fingerprint)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, operation, key) DO UPDATE
       SET fingerprint = EXCLUDED.fingerprint, response_status = NULL,
           response_body = NULL, created_at = now()
       WHERE idempotency_keys.created_at < now() - interval '48 hours'
     RETURNING 1`,
    [userId, operation, key, fingerprint],
  );
  if (claimed.rowCount !== 0) return null;
  const { rows } = await tx.query<{
    fingerprint: string;
    response_status: number;
    response_body: unknown;
  }>(
    `SELECT fingerprint, response_status, response_body FROM idempotency_keys
      WHERE user_id = $1 AND operation = $2 AND key = $3`,
    [userId, operation, key],
  );
  const prior = rows[0]!;
  if (prior.fingerprint !== fingerprint) {
    throw errors.conflict(
      "idempotency_conflict",
      "This Idempotency-Key was already used with a different request",
    );
  }
  return { status: prior.response_status, body: prior.response_body };
}

/** Store the successful response under the claimed key (same transaction). */
export async function saveResponse(
  tx: Tx,
  userId: string,
  operation: IdempotentOperation,
  key: string,
  response: StoredResponse,
): Promise<void> {
  await tx.query(
    `UPDATE idempotency_keys SET response_status = $4, response_body = $5
      WHERE user_id = $1 AND operation = $2 AND key = $3`,
    [userId, operation, key, response.status, JSON.stringify(response.body)],
  );
}
