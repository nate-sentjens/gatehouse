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

  describe("Postgres backstop (D19)", () => {
    const pg = (code: string, constraint?: string) => ({
      code,
      severity: "ERROR",
      constraint,
      message: `secret SQL detail for ${code}`,
    });

    it.each(["22P02", "22001", "22003", "22007", "22008"])("%s → 400 validation_error", (code) => {
      const res = toErrorResponse(pg(code));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("validation_error");
      expect(JSON.stringify(res.body)).not.toMatch(/SQL/);
    });

    it("named constraints map to their spec 409 code", () => {
      expect(toErrorResponse(pg("23505", "orgs_slug_key")).body.error.code).toBe("slug_taken");
      expect(toErrorResponse(pg("23505", "memberships_pkey")).body.error.code).toBe(
        "already_member",
      );
      expect(toErrorResponse(pg("23514", "ticket_types_no_oversell")).body.error.code).toBe(
        "sold_out",
      );
    });

    it.each(["23505", "23503", "23514", "23P01"])(
      "unnamed %s → 409 invalid_order_state",
      (code) => {
        const res = toErrorResponse(pg(code, "some_other_constraint"));
        expect(res.status).toBe(409);
        expect(res.body.error.code).toBe("invalid_order_state");
        expect(JSON.stringify(res.body)).not.toMatch(/SQL|some_other/);
      },
    );

    it("other database errors stay a generic 500", () => {
      for (const code of ["42P01", "40001", "XX000"]) {
        expect(toErrorResponse(pg(code))).toEqual({
          status: 500,
          body: { error: { code: "internal_error", message: "Internal server error" } },
        });
      }
    });

    it("framework codes are not mistaken for SQLSTATEs", () => {
      expect(
        toErrorResponse({ code: "FST_ERR_CTP_INVALID_MEDIA_TYPE", statusCode: 415 }).status,
      ).toBe(400);
    });
  });

  describe("overload (D21)", () => {
    const busy = {
      error: { code: "service_unavailable", message: "The service is busy; retry shortly" },
    };
    it("a full pool is 503 service_unavailable", () => {
      expect(toErrorResponse(new Error("timeout exceeded when trying to connect"))).toEqual({
        status: 503,
        body: busy,
      });
    });
    it("statement timeout (57014) and too many connections (53300) are 503", () => {
      for (const code of ["57014", "53300"]) {
        const err = Object.assign(new Error("x"), { code, severity: "ERROR" });
        expect(toErrorResponse(err)).toEqual({ status: 503, body: busy });
      }
    });
    it("other errors stay 500", () => {
      expect(toErrorResponse(new Error("boom")).status).toBe(500);
    });
  });
});
