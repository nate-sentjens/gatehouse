import { describe, expect, it } from "vitest";
import { mayMoveEvent } from "../routes/events.js";
import { canSeeTeam, isLead, leadsTeam, scopeOf, visibleEventSql } from "./access.js";
import { rawTeamRef } from "./teams.js";

describe("R181, R182: team ids compare in lowercase", () => {
  it("rawTeamRef lowercases a well-formed id and rejects a malformed one", () => {
    const id = "0F8FAD5B-D9CB-469F-A165-70867728950E";
    expect(rawTeamRef({ team_id: id }, "team_id")).toBe(id.toLowerCase());
    expect(rawTeamRef({ team_id: null }, "team_id")).toBeNull();
    expect(() => rawTeamRef({ team_id: "x" }, "team_id")).toThrow();
  });
});

// Toronto > Music; resolved subtrees as eventScope's CTE would return them.
const TORONTO = "t-toronto";
const MUSIC = "t-music";
const SPORTS = "t-sports";

const owner = scopeOf("owner", [{ id: MUSIC, lead: false }]);
const freeStaff = scopeOf("staff", []);
const musicMember = scopeOf("staff", [{ id: MUSIC, lead: false }]);
const musicLead = scopeOf("staff", [{ id: MUSIC, lead: true }]);
const torontoLead = scopeOf("staff", [
  { id: TORONTO, lead: true },
  { id: MUSIC, lead: true },
  { id: SPORTS, lead: true },
]);

describe("R172–R175: who sees an event", () => {
  it("R173: an owner in a team still sees every event", () => {
    expect(owner.seesAll).toBe(true);
    expect(canSeeTeam(owner, SPORTS)).toBe(true);
  });

  it("R173: the owner shortcut (no team rows) still sees everything and isn't a lead", () => {
    const shortcut = scopeOf("owner", []);
    expect(shortcut.seesAll).toBe(true);
    expect(canSeeTeam(shortcut, SPORTS)).toBe(true);
    expect(isLead(shortcut)).toBe(false);
  });

  it("R174: staff in no team see every event", () => {
    expect(canSeeTeam(freeStaff, TORONTO)).toBe(true);
    expect(canSeeTeam(freeStaff, null)).toBe(true);
  });

  it("R175: a Music member sees Music and no-team events, never up or sideways", () => {
    expect(canSeeTeam(musicMember, MUSIC)).toBe(true);
    expect(canSeeTeam(musicMember, null)).toBe(true);
    expect(canSeeTeam(musicMember, TORONTO)).toBe(false);
    expect(canSeeTeam(musicMember, SPORTS)).toBe(false);
  });

  it("R172: nobody leads an event with no team; a lead leads their subtree", () => {
    expect(leadsTeam(torontoLead, null)).toBe(false);
    expect(leadsTeam(torontoLead, SPORTS)).toBe(true);
    expect(leadsTeam(musicMember, MUSIC)).toBe(false);
    expect(isLead(musicLead)).toBe(true);
    expect(isLead(freeStaff)).toBe(false);
  });

  it("R177: the list predicate numbers its parameters from `first`", () => {
    expect(visibleEventSql("e.team_id", 4)).toBe(
      "($4::boolean OR e.team_id IS NULL OR e.team_id = ANY($5::uuid[]))",
    );
  });
});

describe("R182: moving an event between teams", () => {
  it("owner moves anywhere, including to no team", () => {
    expect(mayMoveEvent(owner, MUSIC, null)).toBe(true);
    expect(mayMoveEvent(owner, null, SPORTS)).toBe(true);
  });

  it("a lead of both teams moves it; never to no team", () => {
    expect(mayMoveEvent(torontoLead, MUSIC, SPORTS)).toBe(true);
    expect(mayMoveEvent(torontoLead, MUSIC, null)).toBe(false);
    expect(mayMoveEvent(torontoLead, null, MUSIC)).toBe(false);
  });

  it("a lead of only one side, a member and staff in no team get 403", () => {
    expect(mayMoveEvent(musicLead, MUSIC, SPORTS)).toBe(false);
    expect(mayMoveEvent(musicMember, MUSIC, SPORTS)).toBe(false);
    expect(mayMoveEvent(freeStaff, MUSIC, SPORTS)).toBe(false);
  });
});
