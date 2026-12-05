import { describe, expect, it } from "vitest";
import { dummyHash, hashPassword, verifyPassword } from "./passwords.js";

describe("passwords (R33)", () => {
  it("hashes with argon2id, salted, and verifies", async () => {
    const a = await hashPassword("correct-horse-battery");
    const b = await hashPassword("correct-horse-battery");
    expect(a).toMatch(/^\$argon2id\$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("correct-horse-battery");
    expect(await verifyPassword(a, "correct-horse-battery")).toBe(true);
    expect(await verifyPassword(a, "wrong-password")).toBe(false);
  });

  it("never throws on a malformed stored hash", async () => {
    expect(await verifyPassword("not-a-hash", "whatever-123")).toBe(false);
  });

  it("the dummy hash rejects ordinary passwords", async () => {
    expect(await verifyPassword(await dummyHash(), "correct-horse-battery")).toBe(false);
  });
});
