import { describe, expect, it } from "vitest";
import { refundFingerprint } from "./refunds.js";

const O = "11111111-0000-4000-8000-000000000000";
const R = "22222222-0000-4000-8000-000000000000";
const A = "aaaaaaaa-0000-4000-8000-000000000000";
const B = "bbbbbbbb-0000-4000-8000-000000000000";

describe("refundFingerprint (R110)", () => {
  it("ignores ticket order and id casing", () => {
    expect(refundFingerprint(O, R, [B, A])).toBe(refundFingerprint(O, R, [A.toUpperCase(), B]));
  });
  it("differs for another order or another ticket set", () => {
    expect(refundFingerprint(O, R, [A])).not.toBe(refundFingerprint(O, R, [B]));
    expect(refundFingerprint(O, R, [A])).not.toBe(refundFingerprint(O, A, [A]));
  });
});
