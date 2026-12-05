import { describe, expect, it } from "vitest";
import { generateToken, hashToken, TOKEN_TTL_SECONDS } from "./tokens.js";

describe("tokens (R36, D4)", () => {
  it("tokens live exactly 24 hours", () => {
    expect(TOKEN_TTL_SECONDS).toBe(86_400);
  });
  it("tokens are 256-bit base64url and hashed deterministically", () => {
    const t = generateToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(t);
    expect(hashToken(t).equals(hashToken(t))).toBe(true);
    expect(hashToken(t)).toHaveLength(32);
  });
});
