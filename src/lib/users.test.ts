import { describe, expect, it } from "vitest";
import { userView } from "./users.js";

describe("userView (R38)", () => {
  it("exposes only id, email, name, created_at", () => {
    const row = {
      id: "u1",
      email: "Ada@Example.com",
      name: "Ada",
      created_at: new Date("2026-01-02T03:04:05.006Z"),
      password_hash: "$argon2id$secret",
    };
    expect(userView(row)).toEqual({
      id: "u1",
      email: "Ada@Example.com",
      name: "Ada",
      created_at: "2026-01-02T03:04:05.006Z",
    });
  });
});
