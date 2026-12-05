import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError } from "./errors.js";
import { NUL_IN_BODY, containsNul, parseBody } from "./validation.js";

describe("NUL bytes in JSON bodies (R157)", () => {
  it("finds U+0000 in strings, nested values and keys", () => {
    expect(containsNul(JSON.parse('{"to_email":"a\\u0000@x.com"}'))).toBe(true);
    expect(containsNul({ items: [{ name: "ok" }, { name: "b\u0000" }] })).toBe(true);
    expect(containsNul({ ["k\u0000"]: 1 })).toBe(true);
  });

  it("passes ordinary bodies, including an escaped backslash-u text", () => {
    expect(containsNul({ a: "plain", b: 1, c: null, d: [true, "x"] })).toBe(false);
    expect(containsNul(JSON.parse('{"a":"\\\\u0000"}'))).toBe(false);
  });

  it("walks very deep nesting without overflowing the stack", () => {
    const deep = JSON.parse("[".repeat(300_000) + "]".repeat(300_000));
    expect(containsNul(deep)).toBe(false);
  });

  it("parseBody reports a NUL body as 400 validation_error", () => {
    const schema = z.strictObject({ to_email: z.string() });
    try {
      parseBody(schema, NUL_IN_BODY);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).status).toBe(400);
      expect((e as AppError).code).toBe("validation_error");
    }
  });
});
