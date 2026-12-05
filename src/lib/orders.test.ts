import { describe, expect, it } from "vitest";
import { effectiveStatus, mergeLines } from "./orders.js";

const A = "aaaaaaaa-0000-4000-8000-000000000000";
const B = "bbbbbbbb-0000-4000-8000-000000000000";

describe("mergeLines (R78, R84)", () => {
  it("adds lines of one ticket type and sorts by id", () => {
    expect(
      mergeLines([
        { ticket_type_id: B, quantity: 1 },
        { ticket_type_id: A, quantity: 2 },
        { ticket_type_id: B, quantity: 3 },
      ]),
    ).toEqual([
      { ticket_type_id: A, quantity: 2 },
      { ticket_type_id: B, quantity: 4 },
    ]);
  });
  it("gives the same result whatever the line order or split", () => {
    const one = mergeLines([
      { ticket_type_id: A, quantity: 2 },
      { ticket_type_id: B, quantity: 1 },
    ]);
    const two = mergeLines([
      { ticket_type_id: B, quantity: 1 },
      { ticket_type_id: A, quantity: 1 },
      { ticket_type_id: A.toUpperCase(), quantity: 1 },
    ]);
    expect(JSON.stringify(two)).toBe(JSON.stringify(one));
  });
});

describe("effectiveStatus (R94, R95)", () => {
  const now = new Date("2027-01-01T00:00:10Z");
  it("shows a pending order past expires_at as expired", () => {
    expect(
      effectiveStatus({ status: "pending", expires_at: new Date("2027-01-01T00:00:10Z") }, now),
    ).toBe("expired");
    expect(
      effectiveStatus({ status: "pending", expires_at: new Date("2027-01-01T00:00:11Z") }, now),
    ).toBe("pending");
  });
  it("leaves other statuses alone", () => {
    expect(effectiveStatus({ status: "paid", expires_at: new Date(0) }, now)).toBe("paid");
  });
});
