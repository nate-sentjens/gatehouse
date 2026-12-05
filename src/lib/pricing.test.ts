import { describe, expect, it } from "vitest";
import { orderTotals, priceUnit, refundedAmount, unitTax } from "./pricing.js";

describe("R205: tax", () => {
  it("rounds to the nearest cent, halves up, in integer maths", () => {
    expect(unitTax(25, 0, 1000)).toBe(3); // 2.5
    expect(unitTax(24, 0, 1000)).toBe(2); // 2.4
    expect(unitTax(1000, 300, 1300)).toBe(169);
    expect(unitTax(1000, 0, 0)).toBe(0);
    expect(unitTax(100_000_000, 100_000_000, 2500)).toBe(50_000_000);
  });

  it("taxes the discounted price plus the fee", () => {
    const u = priceUnit(999, 50, 1000, 99);
    expect(u.unit_tax_cents).toBe(95); // (900 + 50) × 10%
  });
});

describe("R207 R208: order totals", () => {
  it("sums each component over the tickets", () => {
    const line = { ...priceUnit(1000, 300, 1300), quantity: 2 };
    expect(orderTotals([line])).toEqual({
      subtotal_cents: 2000,
      discount_cents: 0,
      fees_cents: 600,
      tax_cents: 338,
      total_cents: 2938,
    });
  });

  it("a price-0 ticket with a fee is not free", () => {
    expect(orderTotals([{ ...priceUnit(0, 150, 0), quantity: 1 }]).total_cents).toBe(150);
  });
});

describe("R212 R213: refunded amounts", () => {
  const t = { price_paid_cents: 1000, fee_cents: 300, tax_cents: 169 };
  it("a refund keeps the fee; an event cancel returns it", () => {
    expect(refundedAmount(t, "refund")).toBe(1169);
    expect(refundedAmount(t, "event_cancelled")).toBe(1469);
  });
});
