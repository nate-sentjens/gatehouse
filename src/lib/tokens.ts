import { createHash, randomBytes } from "node:crypto";

/** Bearer tokens: 32 random bytes (256 bits), base64url. Only the hash is stored. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): Buffer {
  return createHash("sha256").update(token, "utf8").digest();
}

/** R102: ticket codes with 256 bits of randomness (>= 128 required). */
export function generateTicketCode(): string {
  return randomBytes(32).toString("base64url");
}

/** R140: webhook signing secrets, 32 random bytes as hex. */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString("hex");
}

/** R36 */
export const TOKEN_TTL_SECONDS = 24 * 60 * 60;
