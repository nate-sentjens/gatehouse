import { describe, expect, it } from "vitest";
import { registerBody } from "./index.js";

const ok = { email: "a@example.com", name: "A" };
const valid = (password: string) => registerBody.safeParse({ ...ok, password }).success;

describe("registerBody password length (R33)", () => {
  it("counts characters, not UTF-16 units", () => {
    expect(valid("😀".repeat(5))).toBe(false); // 5 chars, 10 code units
    expect(valid("😀".repeat(10))).toBe(true);
    expect(valid("😀".repeat(1024))).toBe(true); // 2048 code units
    expect(valid("😀".repeat(1025))).toBe(false);
  });
  it("boundaries 10 and 1024", () => {
    expect(valid("p".repeat(9))).toBe(false);
    expect(valid("p".repeat(10))).toBe(true);
    expect(valid("p".repeat(1024))).toBe(true);
    expect(valid("p".repeat(1025))).toBe(false);
  });
});
