import { describe, expect, it } from "vitest";
import { AppError } from "../http/errors.js";
import { rawTeamRef } from "./teams.js";

const ID = "11111111-0000-4000-8000-000000000000";

describe("rawTeamRef (D26, D29)", () => {
  it("returns the id, null, or undefined when absent", () => {
    expect(rawTeamRef({ team_id: ID }, "team_id")).toBe(ID);
    expect(rawTeamRef({ team_id: null }, "team_id")).toBeNull();
    expect(rawTeamRef({}, "team_id")).toBeUndefined();
    expect(rawTeamRef("nope", "team_id")).toBeUndefined();
  });
  it("a malformed id is 400 validation_error", () => {
    for (const bad of ["x", 1, {}, []]) {
      try {
        rawTeamRef({ parent_team_id: bad }, "parent_team_id");
        expect.unreachable();
      } catch (err) {
        expect(err).toBeInstanceOf(AppError);
        expect((err as AppError).code).toBe("validation_error");
      }
    }
  });
});
