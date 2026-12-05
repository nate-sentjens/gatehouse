import { describe, expect, it } from "vitest";
import { salesOpen } from "./inventory.js";

const t = (s: string) => new Date(`2027-01-01T${s}Z`);

describe("salesOpen (R66, R79)", () => {
  const starts = t("12:00:00");
  it("is open with no window before the event starts", () => {
    expect(salesOpen(t("11:59:59"), null, null, starts)).toBe(true);
  });
  it("closes when the event starts, even without sales_end", () => {
    expect(salesOpen(t("12:00:00"), null, null, starts)).toBe(false);
  });
  it("is closed before sales_start and from sales_end on", () => {
    expect(salesOpen(t("09:00:00"), t("10:00:00"), null, starts)).toBe(false);
    expect(salesOpen(t("10:00:00"), t("10:00:00"), null, starts)).toBe(true);
    expect(salesOpen(t("11:00:00"), null, t("11:00:00"), starts)).toBe(false);
    expect(salesOpen(t("10:59:59"), null, t("11:00:00"), starts)).toBe(true);
  });
});
