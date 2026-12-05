import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError, ERROR_CODES, errors, toErrorResponse } from "./errors.js";

describe("toErrorResponse", () => {
  it("R10: maps AppError to the spec error shape", () => {
    const res = toErrorResponse(errors.conflict("sold_out", "Sold out"));
    expect(res).toEqual({
      status: 409,
      body: { error: { code: "sold_out", message: "Sold out" } },
    });
  });

  it("R11: 400 field details only when present", () => {
    const res = toErrorResponse(errors.validation("Bad", [{ path: "email", message: "required" }]));
    expect(res.status).toBe(400);
    expect(res.body.error.details).toEqual([{ path: "email", message: "required" }]);
    expect(toErrorResponse(errors.validation()).body.error).not.toHaveProperty("details");
  });

  it("R11: ZodError becomes validation_error with paths", () => {
    const parsed = z.strictObject({ a: z.string() }).safeParse({ a: 1 });
    if (parsed.success) throw new Error("expected failure");
    const res = toErrorResponse(parsed.error);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("validation_error");
    expect(res.body.error.details?.[0]?.path).toBe("a");
  });

  it("R11: framework body-too-large becomes 413 payload_too_large", () => {
    const res = toErrorResponse({ code: "FST_ERR_CTP_BODY_TOO_LARGE", statusCode: 413 });
    expect(res).toMatchObject({ status: 413, body: { error: { code: "payload_too_large" } } });
  });

  it("R157: other framework 4xx become 400 validation_error", () => {
    const res = toErrorResponse({ code: "FST_ERR_CTP_INVALID_MEDIA_TYPE", statusCode: 415 });
    expect(res).toMatchObject({ status: 400, body: { error: { code: "validation_error" } } });
  });

  it("never leaks internals for unknown errors", () => {
    const res = toErrorResponse(new Error('relation "users" does not exist at /app/dist/x.js'));
    expect(res).toEqual({
      status: 500,
      body: { error: { code: "internal_error", message: "Internal server error" } },
    });
  });

  it("every AppError code is listed under its status", () => {
    const e = new AppError(409, "last_owner", "x");
    expect(ERROR_CODES[409]).toContain(e.code);
  });
});
