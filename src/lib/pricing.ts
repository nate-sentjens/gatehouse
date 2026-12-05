/**
 * delta-2 pricing (R205–R208, R212–R214, D34). Pure integer maths; every
 * amount is in cents and non-negative.
 */

/** R205: `(price_paid + fee) × bps / 10,000`, to the nearest cent, halves up. */
export function unitTax(pricePaid: number, fee: number, taxRateBps: number): number {
  return Math.floor(((pricePaid + fee) * taxRateBps + 5000) / 10000);
}

/** A ticket's price snapshot (per order line, D34). */
export interface UnitPrice {
  unit_price_cents: number;
  unit_discount_cents: number;
  unit_fee_cents: number;
  unit_tax_cents: number;
}

/** R205: the snapshot for one ticket of a type, given its discount (F21). */
export function priceUnit(price: number, fee: number, taxRateBps: number, discount = 0): UnitPrice {
  const paid = price - discount;
  return {
    unit_price_cents: price,
    unit_discount_cents: discount,
    unit_fee_cents: fee,
    unit_tax_cents: unitTax(paid, fee, taxRateBps),
  };
}

/** What one ticket costs the buyer. */
export function unitTotal(u: UnitPrice): number {
  return u.unit_price_cents - u.unit_discount_cents + u.unit_fee_cents + u.unit_tax_cents;
}

/** R207: order breakdown, each a sum over the order's tickets. */
export function orderTotals(lines: (UnitPrice & { quantity: number })[]) {
  const sum = (f: (l: UnitPrice) => number) => lines.reduce((n, l) => n + l.quantity * f(l), 0);
  const subtotal = sum((l) => l.unit_price_cents);
  const discount = sum((l) => l.unit_discount_cents);
  const fees = sum((l) => l.unit_fee_cents);
  const tax = sum((l) => l.unit_tax_cents);
  return {
    subtotal_cents: subtotal,
    discount_cents: discount,
    fees_cents: fees,
    tax_cents: tax,
    total_cents: subtotal - discount + fees + tax,
  };
}

/** R212 / R213: what a voided ticket pays back. Fees only on event cancel. */
export function refundedAmount(
  t: { price_paid_cents: number; fee_cents: number; tax_cents: number },
  reason: "refund" | "event_cancelled",
): number {
  return t.price_paid_cents + t.tax_cents + (reason === "event_cancelled" ? t.fee_cents : 0);
}
