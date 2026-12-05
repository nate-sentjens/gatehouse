import { describe, expect, it } from "vitest";
import { appliesTo, unitDiscount, usable } from "./promo.js";
import { priceUnit, unitTotal } from "./pricing.js";

describe("R206: per-ticket discount", () => {
  it("percent floors per ticket", () => {
    expect(unitDiscount({ discount_type: "percent", discount_value: 10 }, 999)).toBe(99);
    expect(unitDiscount({ discount_type: "percent", discount_value: 100 }, 999)).toBe(999);
    expect(unitDiscount({ discount_type: "percent", discount_value: 33 }, 1)).toBe(0);
  });
  it("amount caps at the price", () => {
    expect(unitDiscount({ discount_type: "amount", discount_value: 5000 }, 400)).toBe(400);
    expect(unitDiscount({ discount_type: "amount", discount_value: 150 }, 400)).toBe(150);
  });
  it("fees are never discounted; tax is on the discounted price + fee (R205)", () => {
    const u = priceUnit(999, 50, 1300, 99);
    expect(u.unit_fee_cents).toBe(50);
    expect(u.unit_tax_cents).toBe(124); // (900 + 50) × 13% = 123.5 → 124
    expect(unitTotal(u)).toBe(900 + 50 + 124);
  });
});

describe("R193, R194, R196: when a code works", () => {
  const base = { active: true, starts_at: null, ends_at: null, ticket_type_ids: [] as string[] };
  const now = new Date("2026-12-05T12:00:00Z");
  it("empty ticket_type_ids means every type", () => {
    expect(appliesTo(base, "any")).toBe(true);
    expect(appliesTo({ ticket_type_ids: ["a"] }, "b")).toBe(false);
  });
  it("inactive, before starts_at, at or after ends_at, or no eligible type → unusable", () => {
    expect(usable(base, ["t"], now)).toBe(true);
    expect(usable({ ...base, active: false }, ["t"], now)).toBe(false);
    expect(usable({ ...base, starts_at: new Date("2027-01-01T00:00:00Z") }, ["t"], now)).toBe(false);
    expect(usable({ ...base, ends_at: now }, ["t"], now)).toBe(false);
    expect(usable({ ...base, ticket_type_ids: ["x"] }, ["t"], now)).toBe(false);
    expect(usable({ ...base, ticket_type_ids: ["x"] }, ["t", "x"], now)).toBe(true);
  });
});
