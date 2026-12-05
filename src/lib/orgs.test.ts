import { describe, expect, it } from "vitest";
import { isUuid, orgView, wouldRemoveLastOwner } from "./orgs.js";

describe("wouldRemoveLastOwner (R47)", () => {
  it("blocks demoting or removing the only owner", () => {
    expect(wouldRemoveLastOwner("owner", "staff", 1)).toBe(true);
    expect(wouldRemoveLastOwner("owner", null, 1)).toBe(true);
  });
  it("allows it when another owner remains", () => {
    expect(wouldRemoveLastOwner("owner", "staff", 2)).toBe(false);
    expect(wouldRemoveLastOwner("owner", null, 2)).toBe(false);
  });
  it("never blocks changes to staff or keeping an owner an owner", () => {
    expect(wouldRemoveLastOwner("staff", null, 1)).toBe(false);
    expect(wouldRemoveLastOwner("staff", "owner", 1)).toBe(false);
    expect(wouldRemoveLastOwner("owner", "owner", 1)).toBe(false);
  });
});

describe("isUuid (R12)", () => {
  it("accepts UUIDs and rejects anything else", () => {
    expect(isUuid("00000000-0000-4000-8000-000000000000")).toBe(true);
    expect(isUuid("not-an-id")).toBe(false);
    expect(isUuid("00000000-0000-4000-8000-000000000000' OR 1=1")).toBe(false);
  });
});

describe("orgView", () => {
  it("returns id, name, slug and a Z timestamp", () => {
    const row = { id: "o1", name: "Acme", slug: "acme", created_at: new Date(0), seq: 7 };
    expect(orgView(row)).toEqual({
      id: "o1",
      name: "Acme",
      slug: "acme",
      created_at: "1970-01-01T00:00:00.000Z",
    });
  });
});
