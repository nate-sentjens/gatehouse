import { describe, expect, it } from "vitest";
import { createOrderBody, payBody } from "./index.js";

const item = { ticket_type_id: "00000000-0000-4000-8000-000000000001", quantity: 1 };

describe("createOrderBody promo_code (final audit)", () => {
  it("accepts null as absent", () => {
    const r = createOrderBody.safeParse({ items: [item], promo_code: null });
    expect(r.success).toBe(true);
    expect(r.data?.promo_code ?? undefined).toBeUndefined();
  });
  it("still rejects a non-string code", () => {
    expect(createOrderBody.safeParse({ items: [item], promo_code: 5 }).success).toBe(false);
  });
});

describe("payBody (R90)", () => {
  it("lets any present card_number through for the invalid_card check", () => {
    for (const v of ["4242", 4242, null, true, {}, []]) {
      expect(payBody.safeParse({ card_number: v }).success).toBe(true);
    }
  });
  it("rejects a missing card_number, a missing body and extra keys", () => {
    expect(payBody.safeParse({}).success).toBe(false);
    expect(payBody.safeParse(undefined).success).toBe(false);
    expect(payBody.safeParse({ card_number: "x", extra: 1 }).success).toBe(false);
  });
});
