import { describe, expect, it } from "vitest";
import { malformedIdParams } from "./params.js";

describe("malformedIdParams (R157)", () => {
  it("flags *Id params that aren't UUIDs", () => {
    expect(
      malformedIdParams({ orgId: "abc", eventId: "00000000-0000-4000-8000-000000000000" }),
    ).toEqual(["orgId"]);
    expect(malformedIdParams({ userId: "' OR 1=1 --" })).toEqual(["userId"]);
  });
  it("ignores other params and accepts UUIDs", () => {
    expect(malformedIdParams({ slug: "not-a-uuid" })).toEqual([]);
    expect(malformedIdParams({ orgId: "00000000-0000-4000-8000-000000000000" })).toEqual([]);
    expect(malformedIdParams(undefined)).toEqual([]);
  });
});
