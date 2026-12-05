// delta-1: Addendum A (teams). F17 teams (R159–R171, R187), F18 team-scoped
// access (R172–R182), F19 lead powers (R183–R186). Black box, written from
// SPEC.md and spec/delta-1.md.
import { describe, expect, it } from "vitest";
import { del, expectError, get, patch, post } from "./lib/client";
import {
  addMember,
  addTeamMember,
  buy,
  createOrder,
  EVENT_BODY,
  expectStatus,
  listAll,
  newEvent,
  newOrg,
  newTeam,
  newTicketType,
  newUser,
  newWebhook,
  publish,
  refund,
  sleep,
  startReceiver,
  type User,
} from "./fixtures";

/**
 * Org with owner and a tree:  Toronto > Music, Toronto > Sports.
 * torontoLead leads Toronto; musicLead leads Music; musicMember is a member of
 * Music; freeStaff is staff in no team. Users are org staff unless noted.
 */
async function world() {
  const owner = await newUser();
  const org = await newOrg(owner.token);
  const users: Record<string, User> = {};
  for (const k of ["torontoLead", "musicLead", "musicMember", "freeStaff"]) {
    users[k] = await newUser();
    await addMember(org.id, owner.token, users[k]!.email, "staff");
  }
  const outsider = await newUser();
  const toronto = await newTeam(org.id, owner.token, null, "Toronto");
  const music = await newTeam(org.id, owner.token, toronto.id, "Music");
  const sports = await newTeam(org.id, owner.token, toronto.id, "Sports");
  await addTeamMember(org.id, toronto.id, owner.token, users.torontoLead!.user.id, "lead");
  await addTeamMember(org.id, music.id, owner.token, users.musicLead!.user.id, "lead");
  await addTeamMember(org.id, music.id, owner.token, users.musicMember!.user.id, "member");
  return {
    owner,
    org,
    outsider,
    toronto,
    music,
    sports,
    torontoLead: users.torontoLead!,
    musicLead: users.musicLead!,
    musicMember: users.musicMember!,
    freeStaff: users.freeStaff!,
  };
}

/** A published event (one ticket type) owned by `teamId` (null = no team). */
async function teamEvent(orgId: string, ownerToken: string, teamId: string | null, price = 1000) {
  const ev = await newEvent(orgId, ownerToken, { team_id: teamId });
  const tt = await newTicketType(orgId, ev.id, ownerToken, { price_cents: price });
  await publish(orgId, ev.id, ownerToken);
  return { event: ev, tt };
}

const teamsPath = (orgId: string) => `/api/orgs/${orgId}/teams`;
const membersPath = (orgId: string, teamId: string) => `/api/orgs/${orgId}/teams/${teamId}/members`;

// ------------------------------------------------------------------ F17

describe("F17 teams", () => {
  // delta-1: R159 root teams are owner-only; response is {team}.
  it("R159: an owner creates a root team; staff, leads get 403 and outsiders 404", async () => {
    const w = await world();
    const res = await post(teamsPath(w.org.id), { name: "Montreal" }, w.owner.token);
    expectStatus(res, 201);
    expect(res.body.team.name).toBe("Montreal");
    expect(res.body.team.parent_team_id).toBeNull();
    expect(res.body.team.id).toBeTypeOf("string");
    expectError(await post(teamsPath(w.org.id), { name: "X" }, w.freeStaff.token), 403, "forbidden");
    expectError(await post(teamsPath(w.org.id), { name: "X" }, w.torontoLead.token), 403, "forbidden");
    expectError(await post(teamsPath(w.org.id), { name: "X" }, w.outsider.token), 404, "not_found");
    expectError(await post(teamsPath(w.org.id), { name: "X" }), 401, "unauthenticated");
  });

  // delta-1: R159 the lead of a team or of any ancestor creates children under it.
  it("R159: the lead of a team or an ancestor creates child teams; a member gets 403", async () => {
    const w = await world();
    const byOwnLead = await post(teamsPath(w.org.id), { name: "Jazz", parent_team_id: w.music.id }, w.musicLead.token);
    expectStatus(byOwnLead, 201);
    expect(byOwnLead.body.team.parent_team_id).toBe(w.music.id);
    const byAncestorLead = await post(
      teamsPath(w.org.id),
      { name: "Rock", parent_team_id: w.music.id },
      w.torontoLead.token,
    );
    expectStatus(byAncestorLead, 201);
    // Leading Music gives nothing over Sports (sideways) or Toronto (up).
    expectError(
      await post(teamsPath(w.org.id), { name: "X", parent_team_id: w.sports.id }, w.musicLead.token),
      403,
      "forbidden",
    );
    expectError(
      await post(teamsPath(w.org.id), { name: "X", parent_team_id: w.music.id }, w.musicMember.token),
      403,
      "forbidden",
    );
  });

  // delta-1: R160 any member lists teams with id, name, parent_team_id.
  it("R160: any org member lists the org's teams with id, name and parent_team_id", async () => {
    const w = await world();
    const items = await listAll(teamsPath(w.org.id), w.freeStaff.token);
    expect(items.map((t: any) => t.name)).toEqual(["Toronto", "Music", "Sports"]); // oldest first (R15)
    const music = items.find((t: any) => t.id === w.music.id);
    expect(music.parent_team_id).toBe(w.toronto.id);
    expect(items[0].parent_team_id).toBeNull();
    expectError(await get(teamsPath(w.org.id), w.outsider.token), 404, "not_found");
  });

  // delta-1: R161 owner-only PATCH of name and/or parent.
  it("R161: the owner renames and re-parents a team; a lead gets 403", async () => {
    const w = await world();
    const renamed = await patch(`${teamsPath(w.org.id)}/${w.sports.id}`, { name: "Athletics" }, w.owner.token);
    expectStatus(renamed, 200);
    expect(renamed.body.team.name).toBe("Athletics");
    expect(renamed.body.team.parent_team_id).toBe(w.toronto.id);
    const moved = await patch(`${teamsPath(w.org.id)}/${w.sports.id}`, { parent_team_id: w.music.id }, w.owner.token);
    expectStatus(moved, 200);
    expect(moved.body.team.parent_team_id).toBe(w.music.id);
    const root = await patch(`${teamsPath(w.org.id)}/${w.sports.id}`, { parent_team_id: null }, w.owner.token);
    expectStatus(root, 200);
    expect(root.body.team.parent_team_id).toBeNull();
    expectError(
      await patch(`${teamsPath(w.org.id)}/${w.music.id}`, { name: "Y" }, w.torontoLead.token),
      403,
      "forbidden",
    );
  });

  // delta-1: R162 owner deletes an empty team; memberships go with it.
  it("R162: the owner deletes an empty team (204) and its memberships; a lead gets 403", async () => {
    const w = await world();
    expectError(await del(`${teamsPath(w.org.id)}/${w.music.id}`, w.torontoLead.token), 403, "forbidden");
    expectStatus(await del(`${teamsPath(w.org.id)}/${w.music.id}`, w.owner.token), 204);
    const items = await listAll(teamsPath(w.org.id), w.owner.token);
    expect(items.map((t: any) => t.id)).not.toContain(w.music.id);
    expectError(await get(membersPath(w.org.id, w.music.id), w.owner.token), 404, "not_found");
  });

  // delta-1: R162 a team with child teams or events can't be deleted.
  it("R162: deleting a team with child teams or events returns 409 team_not_empty", async () => {
    const w = await world();
    expectError(await del(`${teamsPath(w.org.id)}/${w.toronto.id}`, w.owner.token), 409, "team_not_empty");
    await newEvent(w.org.id, w.owner.token, { team_id: w.sports.id });
    expectError(await del(`${teamsPath(w.org.id)}/${w.sports.id}`, w.owner.token), 409, "team_not_empty");
  });

  // delta-1: R163 at most 5 levels, on create and on move.
  it("R163: a sixth level returns 400 team_too_deep, on create and on move", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    let parent: any = null;
    const chain: any[] = [];
    for (let level = 1; level <= 5; level++) {
      parent = await newTeam(org.id, owner.token, parent ? parent.id : null, `L${level}`);
      chain.push(parent);
    }
    expectError(
      await post(teamsPath(org.id), { name: "L6", parent_team_id: chain[4].id }, owner.token),
      400,
      "team_too_deep",
    );
    // A two-level subtree moved under level 4 would put its child at level 6.
    const a = await newTeam(org.id, owner.token, null, "A");
    await newTeam(org.id, owner.token, a.id, "A1");
    expectError(
      await patch(`${teamsPath(org.id)}/${a.id}`, { parent_team_id: chain[3].id }, owner.token),
      400,
      "team_too_deep",
    );
    expectStatus(await patch(`${teamsPath(org.id)}/${a.id}`, { parent_team_id: chain[2].id }, owner.token), 200);
  });

  // delta-1: R164 no cycles.
  it("R164: a parent that is the team itself or a descendant returns 400 team_cycle", async () => {
    const w = await world();
    expectError(
      await patch(`${teamsPath(w.org.id)}/${w.toronto.id}`, { parent_team_id: w.toronto.id }, w.owner.token),
      400,
      "team_cycle",
    );
    expectError(
      await patch(`${teamsPath(w.org.id)}/${w.toronto.id}`, { parent_team_id: w.music.id }, w.owner.token),
      400,
      "team_cycle",
    );
  });

  // delta-1: R164 concurrency: two crossing moves can't both succeed.
  it("R164: concurrent moves of A under B and B under A never create a cycle", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    for (let round = 0; round < 5; round++) {
      const a = await newTeam(org.id, owner.token, null, `A${round}`);
      const b = await newTeam(org.id, owner.token, null, `B${round}`);
      const [ra, rb] = await Promise.all([
        patch(`${teamsPath(org.id)}/${a.id}`, { parent_team_id: b.id }, owner.token),
        patch(`${teamsPath(org.id)}/${b.id}`, { parent_team_id: a.id }, owner.token),
      ]);
      expect([ra.status, rb.status].sort()).toEqual([200, 400]);
      expectError(ra.status === 400 ? ra : rb, 400, "team_cycle");
    }
  });

  // delta-1: R165 teams of other orgs are 404.
  it("R165: a team of another org is 404, as a path id or as parent_team_id", async () => {
    const w = await world();
    const other = await world();
    expectError(await get(membersPath(w.org.id, other.music.id), w.owner.token), 404, "not_found");
    expectError(
      await patch(`${teamsPath(w.org.id)}/${other.music.id}`, { name: "x" }, w.owner.token),
      404,
      "not_found",
    );
    expectError(
      await post(teamsPath(w.org.id), { name: "x", parent_team_id: other.music.id }, w.owner.token),
      404,
      "not_found",
    );
  });

  // delta-1: R166 team members list shape.
  it("R166: any org member lists a team's members as {user, role}", async () => {
    const w = await world();
    const items = await listAll(membersPath(w.org.id, w.music.id), w.freeStaff.token);
    expect(items).toHaveLength(2);
    for (const m of items) expect(Object.keys(m).sort()).toEqual(["role", "user"]);
    const roles = Object.fromEntries(items.map((m: any) => [m.user.id, m.role]));
    expect(roles[w.musicLead.user.id]).toBe("lead");
    expect(roles[w.musicMember.user.id]).toBe("member");
  });

  // delta-1: R167 add member: 201 {team_id, user, role}; user must be an org member.
  it("R167: the owner adds a member (201 {team_id, user, role}); a non-member user is 404", async () => {
    const w = await world();
    const res = await post(
      membersPath(w.org.id, w.sports.id),
      { user_id: w.freeStaff.user.id, role: "member" },
      w.owner.token,
    );
    expectStatus(res, 201);
    expect(res.body.team_id).toBe(w.sports.id);
    expect(res.body.user.id).toBe(w.freeStaff.user.id);
    expect(res.body.role).toBe("member");
    expectError(
      await post(membersPath(w.org.id, w.sports.id), { user_id: w.outsider.user.id, role: "member" }, w.owner.token),
      404,
      "not_found",
    );
    for (const body of [{}, { user_id: w.freeStaff.user.id, role: "owner" }]) {
      expectError(await post(membersPath(w.org.id, w.music.id), body, w.owner.token), 400);
    }
  });

  // delta-1: R167 a lead manages teams in their subtree; others get 403.
  it("R167: a lead adds and removes members in their subtree; a member and staff in no team get 403", async () => {
    const w = await world();
    // musicMember is already in a team of Toronto's subtree, so Toronto's lead may add them to Sports.
    const added = await post(
      membersPath(w.org.id, w.sports.id),
      { user_id: w.musicMember.user.id, role: "lead" },
      w.torontoLead.token,
    );
    expectStatus(added, 201);
    expectStatus(await del(`${membersPath(w.org.id, w.sports.id)}/${w.musicMember.user.id}`, w.torontoLead.token), 204);
    expectError(
      await post(membersPath(w.org.id, w.music.id), { user_id: w.torontoLead.user.id, role: "member" }, w.musicMember.token),
      403,
      "forbidden",
    );
    expectError(
      await post(membersPath(w.org.id, w.music.id), { user_id: w.torontoLead.user.id, role: "member" }, w.freeStaff.token),
      403,
      "forbidden",
    );
  });

  // delta-1: R168 only an owner adds a user to their first team.
  it("R168: a lead can't add a user to their first team, or a user from outside their subtree (403)", async () => {
    const w = await world();
    expectError(
      await post(membersPath(w.org.id, w.music.id), { user_id: w.freeStaff.user.id, role: "member" }, w.musicLead.token),
      403,
      "forbidden",
    );
    // Put freeStaff in Sports: now in a team, but not in Music's subtree.
    await addTeamMember(w.org.id, w.sports.id, w.owner.token, w.freeStaff.user.id, "member");
    expectError(
      await post(membersPath(w.org.id, w.music.id), { user_id: w.freeStaff.user.id, role: "member" }, w.musicLead.token),
      403,
      "forbidden",
    );
    // Toronto's subtree contains Sports, so Toronto's lead can.
    expectStatus(
      await post(membersPath(w.org.id, w.music.id), { user_id: w.freeStaff.user.id, role: "member" }, w.torontoLead.token),
      201,
    );
  });

  // delta-1: R168 only an owner removes a user from their last team, leads themselves included.
  it("R168: a lead can't remove a user, or themselves, from their last team (403); the owner can", async () => {
    const w = await world();
    expectError(
      await del(`${membersPath(w.org.id, w.music.id)}/${w.musicMember.user.id}`, w.musicLead.token),
      403,
      "forbidden",
    );
    expectError(
      await del(`${membersPath(w.org.id, w.music.id)}/${w.musicLead.user.id}`, w.musicLead.token),
      403,
      "forbidden",
    );
    expectStatus(await del(`${membersPath(w.org.id, w.music.id)}/${w.musicMember.user.id}`, w.owner.token), 204);
  });

  // delta-1: R169 several teams, one role each; duplicate add is 409 whatever the role.
  it("R169: a user can be in several teams; adding them again returns 409 already_member whatever the role", async () => {
    const w = await world();
    expectStatus(
      await post(membersPath(w.org.id, w.sports.id), { user_id: w.musicMember.user.id, role: "lead" }, w.owner.token),
      201,
    );
    for (const role of ["member", "lead"]) {
      expectError(
        await post(membersPath(w.org.id, w.music.id), { user_id: w.musicMember.user.id, role }, w.owner.token),
        409,
        "already_member",
      );
    }
  });

  // delta-1: R170 removing someone not in the team is 404.
  it("R170: removing a user who isn't in the team returns 404", async () => {
    const w = await world();
    expectError(
      await del(`${membersPath(w.org.id, w.sports.id)}/${w.musicMember.user.id}`, w.owner.token),
      404,
      "not_found",
    );
  });

  // delta-1: R171 leaving the org removes all team memberships.
  it("R171: removing a user from the org removes them from all its teams", async () => {
    const w = await world();
    expectStatus(await del(`/api/orgs/${w.org.id}/members/${w.musicMember.user.id}`, w.owner.token), 204);
    const items = await listAll(membersPath(w.org.id, w.music.id), w.owner.token);
    expect(items.map((m: any) => m.user.id)).not.toContain(w.musicMember.user.id);
  });

  // delta-1: R168 concurrency: two leads removing one user's last two teams.
  it("R168: two leads removing a user from their two teams at once leave them in one", async () => {
    const w = await world();
    // musicMember in Music and Sports; musicLead leads Music, a Sports lead leads Sports.
    await addTeamMember(w.org.id, w.sports.id, w.owner.token, w.musicMember.user.id, "member");
    const sportsLead = await newUser();
    await addMember(w.org.id, w.owner.token, sportsLead.email, "staff");
    await addTeamMember(w.org.id, w.sports.id, w.owner.token, sportsLead.user.id, "lead");
    const res = await Promise.all([
      del(`${membersPath(w.org.id, w.music.id)}/${w.musicMember.user.id}`, w.musicLead.token),
      del(`${membersPath(w.org.id, w.sports.id)}/${w.musicMember.user.id}`, sportsLead.token),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([204, 403]);
  });
});

// ------------------------------------------------------------------ F18

describe("F18 team-scoped event access", () => {
  // delta-1: R179 team_id on every event object.
  it("R179: events carry team_id on org and public routes; null by default", async () => {
    const w = await world();
    const plain = await newEvent(w.org.id, w.owner.token);
    expect(plain.team_id).toBeNull();
    const { event } = await teamEvent(w.org.id, w.owner.token, w.music.id);
    expect(event.team_id).toBe(w.music.id);
    const org = await get(`/api/orgs/${w.org.id}/events/${event.id}`, w.owner.token);
    expect(org.body.event.team_id).toBe(w.music.id);
    const pub = await get(`/api/events/${event.id}`);
    expectStatus(pub, 200);
    expect(pub.body.event.team_id).toBe(w.music.id);
  });

  // delta-1: R180 team_id must be a team of the same org.
  it("R180: a team_id of another org returns 404 on create and on PATCH", async () => {
    const w = await world();
    const other = await world();
    expectError(
      await post(`/api/orgs/${w.org.id}/events`, { ...EVENT_BODY, team_id: other.music.id }, w.owner.token),
      404,
      "not_found",
    );
    const ev = await newEvent(w.org.id, w.owner.token);
    expectError(
      await patch(`/api/orgs/${w.org.id}/events/${ev.id}`, { team_id: other.music.id }, w.owner.token),
      404,
      "not_found",
    );
  });

  // delta-1: R181 create rules for staff in teams vs staff in no team.
  it("R181: staff in teams create events with no team or a team they cover; staff in no team use any team", async () => {
    const w = await world();
    const path = `/api/orgs/${w.org.id}/events`;
    expectStatus(await post(path, { ...EVENT_BODY, team_id: null }, w.musicMember.token), 201);
    expectStatus(await post(path, { ...EVENT_BODY, team_id: w.music.id }, w.musicMember.token), 201);
    expectStatus(await post(path, { ...EVENT_BODY, team_id: w.music.id }, w.torontoLead.token), 201);
    expectError(await post(path, { ...EVENT_BODY, team_id: w.sports.id }, w.musicMember.token), 403, "forbidden");
    expectError(await post(path, { ...EVENT_BODY, team_id: w.toronto.id }, w.musicMember.token), 403, "forbidden");
    expectStatus(await post(path, { ...EVENT_BODY, team_id: w.sports.id }, w.freeStaff.token), 201);
  });

  // delta-1: R175 R176 no access up or sideways; hidden events are 404.
  it("R175 R176: a Music member gets 404 for Toronto and Sports events, and sees Music and no-team events", async () => {
    const w = await world();
    const ids: Record<string, string> = {};
    for (const [k, team] of [
      ["toronto", w.toronto.id],
      ["music", w.music.id],
      ["sports", w.sports.id],
      ["none", null],
    ] as const) {
      ids[k] = (await newEvent(w.org.id, w.owner.token, { team_id: team })).id;
    }
    const ev = (id: string) => `/api/orgs/${w.org.id}/events/${id}`;
    for (const k of ["toronto", "sports"]) {
      expectError(await get(ev(ids[k]!), w.musicMember.token), 404, "not_found");
      expectError(await patch(ev(ids[k]!), { title: "x" }, w.musicMember.token), 404, "not_found");
      expectError(await post(`${ev(ids[k]!)}/publish`, undefined, w.musicMember.token), 404, "not_found");
      expectError(
        await post(`${ev(ids[k]!)}/ticket-types`, { name: "GA", price_cents: 0, quantity: 1 }, w.musicMember.token),
        404,
        "not_found",
      );
    }
    for (const k of ["music", "none"]) expectStatus(await get(ev(ids[k]!), w.musicMember.token), 200);
    // Toronto's lead covers its whole subtree.
    for (const k of ["toronto", "music", "sports", "none"]) expectStatus(await get(ev(ids[k]!), w.torontoLead.token), 200);
  });

  // delta-1: R177 org event and order lists are filtered by the same rule.
  it("R177: org event and order lists only show events the caller can see", async () => {
    const w = await world();
    const music = await teamEvent(w.org.id, w.owner.token, w.music.id);
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
    const buyer = await newUser();
    const mOrder = await buy(music.event.id, music.tt.id, 1, buyer.token);
    const sOrder = await buy(sports.event.id, sports.tt.id, 1, buyer.token);
    const events = await listAll(`/api/orgs/${w.org.id}/events`, w.musicMember.token);
    const eventIds = events.map((e: any) => e.id);
    expect(eventIds).toContain(music.event.id);
    expect(eventIds).not.toContain(sports.event.id);
    const orders = await listAll(`/api/orgs/${w.org.id}/orders`, w.musicMember.token);
    const orderIds = orders.map((o: any) => o.id);
    expect(orderIds).toContain(mOrder.order.id);
    expect(orderIds).not.toContain(sOrder.order.id);
    const all = await listAll(`/api/orgs/${w.org.id}/orders`, w.freeStaff.token);
    expect(all.map((o: any) => o.id)).toEqual(expect.arrayContaining([mOrder.order.id, sOrder.order.id]));
  });

  // delta-1: R176 orders inside a hidden event are 404 (detail, pay, cancel).
  it("R176: orders of a hidden event are 404 for staff; 403 for staff who can see it", async () => {
    const w = await world();
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
    const buyer = await newUser();
    const created = await createOrder(sports.event.id, buyer.token, [{ ticket_type_id: sports.tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const id = created.body.order.id;
    expectError(await get(`/api/orders/${id}`, w.musicMember.token), 404, "not_found");
    expectError(await post(`/api/orders/${id}/pay`, { card_number: "4242424242424242" }, w.musicMember.token), 404, "not_found");
    expectError(await post(`/api/orders/${id}/cancel`, undefined, w.musicMember.token), 404, "not_found");
    expectStatus(await get(`/api/orders/${id}`, w.freeStaff.token), 200);
    expectError(await post(`/api/orders/${id}/cancel`, undefined, w.freeStaff.token), 403, "forbidden");
  });

  // delta-1: R176 check-in, attendees and CSV of a hidden event are 404.
  it("R176 R124 R127 R134: check-in, attendees and CSV export of a hidden event are 404", async () => {
    const w = await world();
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
    const buyer = await newUser();
    const paid = await buy(sports.event.id, sports.tt.id, 1, buyer.token);
    const base = `/api/orgs/${w.org.id}/events/${sports.event.id}`;
    expectError(await post(`${base}/check-in`, { code: paid.tickets[0].code }, w.musicMember.token), 404, "not_found");
    expectError(await get(`${base}/attendees`, w.musicMember.token), 404, "not_found");
    expectError(await get(`${base}/attendees.csv`, w.musicMember.token), 404, "not_found");
    expectStatus(await post(`${base}/check-in`, { code: paid.tickets[0].code }, w.torontoLead.token), 200);
  });

  // delta-1: R174 staff in no team see all; leaving the last team restores it.
  it("R174: staff in no team see every event; a member removed from their last team sees all again", async () => {
    const w = await world();
    const sports = await newEvent(w.org.id, w.owner.token, { team_id: w.sports.id });
    const path = `/api/orgs/${w.org.id}/events/${sports.id}`;
    expectStatus(await get(path, w.freeStaff.token), 200);
    expectError(await get(path, w.musicMember.token), 404, "not_found");
    expectStatus(await del(`${membersPath(w.org.id, w.music.id)}/${w.musicMember.user.id}`, w.owner.token), 204);
    expectStatus(await get(path, w.musicMember.token), 200);
  });

  // delta-1: R173 owners in teams keep full access.
  it("R173: an owner who is a member of a team still sees every event", async () => {
    const w = await world();
    await addTeamMember(w.org.id, w.music.id, w.owner.token, w.owner.user.id, "member");
    const sports = await newEvent(w.org.id, w.owner.token, { team_id: w.sports.id });
    expectStatus(await get(`/api/orgs/${w.org.id}/events/${sports.id}`, w.owner.token), 200);
    const events = await listAll(`/api/orgs/${w.org.id}/events`, w.owner.token);
    expect(events.map((e: any) => e.id)).toContain(sports.id);
  });

  // delta-1: R178 public routes and buyers' own orders ignore teams.
  it("R178: public routes and a buyer's own orders and tickets are not affected by teams", async () => {
    const w = await world();
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
    expectStatus(await get(`/api/events/${sports.event.id}`), 200);
    // musicMember can't see the Sports event as staff, but buys a ticket for it.
    const paid = await buy(sports.event.id, sports.tt.id, 1, w.musicMember.token);
    expectStatus(await get(`/api/orders/${paid.order.id}`, w.musicMember.token), 200);
    const tickets = await listAll("/api/me/tickets", w.musicMember.token);
    expect(tickets.map((t: any) => t.id)).toContain(paid.tickets[0].id);
  });

  // delta-1: R182 changing team_id: owner, or lead of both teams; never to no team by a lead.
  it("R182: owner or a lead of both teams moves an event; others who can see it get 403", async () => {
    const w = await world();
    const ev = await newEvent(w.org.id, w.owner.token, { team_id: w.music.id });
    const path = `/api/orgs/${w.org.id}/events/${ev.id}`;
    // Toronto's lead leads Music and Sports.
    const moved = await patch(path, { team_id: w.sports.id }, w.torontoLead.token);
    expectStatus(moved, 200);
    expect(moved.body.event.team_id).toBe(w.sports.id);
    expectError(await patch(path, { team_id: null }, w.torontoLead.token), 403, "forbidden");
    // Back to Music by the owner; Music's lead doesn't lead Sports.
    expectStatus(await patch(path, { team_id: w.music.id }, w.owner.token), 200);
    expectError(await patch(path, { team_id: w.sports.id }, w.musicLead.token), 403, "forbidden");
    expectError(await patch(path, { team_id: w.sports.id }, w.musicMember.token), 403, "forbidden");
    expectError(await patch(path, { team_id: w.sports.id }, w.freeStaff.token), 403, "forbidden");
    const cleared = await patch(path, { team_id: null }, w.owner.token);
    expectStatus(cleared, 200);
    expect(cleared.body.event.team_id).toBeNull();
  });
});

// ------------------------------------------------------------------ F19

describe("F19 team leads", () => {
  // delta-1: R183 leads refund events they lead.
  it("R183: a lead refunds orders of events they lead; 403 for an event they see but don't lead; 404 hidden", async () => {
    const w = await world();
    const music = await teamEvent(w.org.id, w.owner.token, w.music.id);
    const none = await teamEvent(w.org.id, w.owner.token, null);
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
    const buyer = await newUser();
    const m = await buy(music.event.id, music.tt.id, 1, buyer.token);
    const n = await buy(none.event.id, none.tt.id, 1, buyer.token);
    const s = await buy(sports.event.id, sports.tt.id, 1, buyer.token);
    expectStatus(await refund(w.org.id, m.order.id, [m.tickets[0].id], w.musicLead.token), 201);
    expectError(await refund(w.org.id, n.order.id, [n.tickets[0].id], w.musicLead.token), 403, "forbidden");
    expectError(await refund(w.org.id, s.order.id, [s.tickets[0].id], w.musicLead.token), 404, "not_found");
    expectError(await refund(w.org.id, n.order.id, [n.tickets[0].id], w.musicMember.token), 403, "forbidden");
  });

  // delta-1: R184 a lead's ledger holds only events they lead; summary matches.
  it("R184: a lead's ledger and summary cover only events they lead; the owner's cover the org", async () => {
    const w = await world();
    const music = await teamEvent(w.org.id, w.owner.token, w.music.id, 1000);
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id, 3000);
    const none = await teamEvent(w.org.id, w.owner.token, null, 5000);
    const buyer = await newUser();
    const m = await buy(music.event.id, music.tt.id, 2, buyer.token);
    await buy(sports.event.id, sports.tt.id, 1, buyer.token);
    await buy(none.event.id, none.tt.id, 1, buyer.token);
    expectStatus(await refund(w.org.id, m.order.id, [m.tickets[0].id], w.owner.token), 201);

    const lead = await get(`/api/orgs/${w.org.id}/ledger`, w.musicLead.token);
    expectStatus(lead, 200);
    expect(lead.body.items.every((e: any) => e.order_id === m.order.id)).toBe(true);
    expect(lead.body.items).toHaveLength(2);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(lead.body.summary).toEqual({ gross_cents: 2000, refunded_cents: 1000, net_cents: 1000, fees_cents: 0, tax_cents: 0 });

    const top = await get(`/api/orgs/${w.org.id}/ledger`, w.torontoLead.token);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(top.body.summary).toEqual({ gross_cents: 5000, refunded_cents: 1000, net_cents: 4000, fees_cents: 0, tax_cents: 0 });
    const owner = await get(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(owner.body.summary).toEqual({ gross_cents: 10000, refunded_cents: 1000, net_cents: 9000, fees_cents: 0, tax_cents: 0 });
  });

  // delta-1: R173 R184 R183 (D27) owner rules win over lead rules (spec-reviewer gap, F19).
  it("R184 R183 R173: an owner who also leads a team keeps the whole-org ledger and refunds any event", async () => {
    const w = await world();
    await addTeamMember(w.org.id, w.music.id, w.owner.token, w.owner.user.id, "lead");
    const music = await teamEvent(w.org.id, w.owner.token, w.music.id, 1000);
    const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id, 3000);
    const none = await teamEvent(w.org.id, w.owner.token, null, 5000);
    const buyer = await newUser();
    await buy(music.event.id, music.tt.id, 1, buyer.token);
    const s = await buy(sports.event.id, sports.tt.id, 1, buyer.token);
    const n = await buy(none.event.id, none.tt.id, 1, buyer.token);
    const before = await get(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
    expectStatus(before, 200);
    expect(before.body.items).toHaveLength(3);
    expect(before.body.summary.gross_cents).toBe(9000);
    expectStatus(await refund(w.org.id, s.order.id, [s.tickets[0].id], w.owner.token), 201);
    expectStatus(await refund(w.org.id, n.order.id, [n.tickets[0].id], w.owner.token), 201);
    const after = await get(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
    expect(after.body.summary).toMatchObject({ gross_cents: 9000, refunded_cents: 8000, net_cents: 1000 });
  });

  // delta-2: R184 R215 (D27, D34) fees and tax in a lead's summary use the same filter as the items (spec-reviewer gap, F19).
  it("R184 R215: a lead's fees_cents and tax_cents cover only events they lead", async () => {
    const w = await world();
    const priced = async (teamId: string, price: number, fee: number) => {
      const ev = await newEvent(w.org.id, w.owner.token, { team_id: teamId, tax_rate_bps: 1000 });
      const tt = await newTicketType(w.org.id, ev.id, w.owner.token, { price_cents: price, fee_cents: fee });
      await publish(w.org.id, ev.id, w.owner.token);
      return { ev, tt };
    };
    // Music: 1000 + 200 fee + 120 tax = 1320 per ticket. Sports: 2000 + 500 + 250 = 2750.
    const music = await priced(w.music.id, 1000, 200);
    const sports = await priced(w.sports.id, 2000, 500);
    const buyer = await newUser();
    const m = await buy(music.ev.id, music.tt.id, 2, buyer.token);
    await buy(sports.ev.id, sports.tt.id, 1, buyer.token);
    // A refund returns price + tax (1120) and keeps the fee.
    expectStatus(await refund(w.org.id, m.order.id, [m.tickets[0].id], w.owner.token), 201);
    const lead = await get(`/api/orgs/${w.org.id}/ledger`, w.musicLead.token);
    expectStatus(lead, 200);
    expect(lead.body.summary).toEqual({ gross_cents: 2640, refunded_cents: 1120, net_cents: 1520, fees_cents: 400, tax_cents: 120 });
    const owner = await get(`/api/orgs/${w.org.id}/ledger`, w.owner.token);
    expect(owner.body.summary).toEqual({ gross_cents: 5390, refunded_cents: 1120, net_cents: 4270, fees_cents: 900, tax_cents: 370 });
  });

  // delta-1: R184 (amendment) 403 only for staff who lead no team; a lead with no events gets an empty ledger.
  it("R184: staff who lead no team get 403; a lead whose teams have no events gets an empty ledger", async () => {
    const w = await world();
    expectError(await get(`/api/orgs/${w.org.id}/ledger`, w.musicMember.token), 403, "forbidden");
    expectError(await get(`/api/orgs/${w.org.id}/ledger`, w.freeStaff.token), 403, "forbidden");
    const res = await get(`/api/orgs/${w.org.id}/ledger`, w.musicLead.token);
    expectStatus(res, 200);
    expect(res.body.items).toEqual([]);
    expect(res.body.next_cursor).toBeNull();
    // delta-2: R215 summary gains fees_cents and tax_cents (0 here: no fees, no tax).
    expect(res.body.summary).toEqual({ gross_cents: 0, refunded_cents: 0, net_cents: 0, fees_cents: 0, tax_cents: 0 });
  });

  // delta-1: R185 a lead manages only their own webhooks; the owner sees all (D28).
  it("R185 R140 R141 R142: a lead creates, lists and deletes only their own webhooks", async () => {
    const w = await world();
    const url = "https://example.com/hook";
    const ownerHook = await newWebhook(w.org.id, w.owner.token, url, ["order.paid"]);
    const leadHook = await newWebhook(w.org.id, w.musicLead.token, url, ["order.paid"]);
    const listed = await listAll(`/api/orgs/${w.org.id}/webhooks`, w.musicLead.token);
    expect(listed.map((h: any) => h.id)).toEqual([leadHook.webhook.id]);
    expectError(await del(`/api/orgs/${w.org.id}/webhooks/${ownerHook.webhook.id}`, w.musicLead.token), 404, "not_found");
    expectError(await post(`/api/orgs/${w.org.id}/webhooks`, { url, events: ["order.paid"] }, w.musicMember.token), 403, "forbidden");
    const all = await listAll(`/api/orgs/${w.org.id}/webhooks`, w.owner.token);
    expect(all.map((h: any) => h.id)).toEqual(expect.arrayContaining([ownerHook.webhook.id, leadHook.webhook.id]));
    expectStatus(await del(`/api/orgs/${w.org.id}/webhooks/${leadHook.webhook.id}`, w.musicLead.token), 204);
  });

  // delta-1: R185 R186 a lead's webhook fires only for events they lead, and goes quiet when they stop leading.
  it("R185 R186 R140: a lead's webhook receives only events they lead; after removal it receives nothing", async () => {
    const w = await world();
    const r = await startReceiver();
    try {
      await newWebhook(w.org.id, w.musicLead.token, r.url, ["order.paid"]);
      const music = await teamEvent(w.org.id, w.owner.token, w.music.id);
      const sports = await teamEvent(w.org.id, w.owner.token, w.sports.id);
      const buyer = await newUser();
      const m = await buy(music.event.id, music.tt.id, 1, buyer.token);
      await buy(sports.event.id, sports.tt.id, 1, buyer.token);
      await r.waitFor((all) => all.length >= 1, 10_000);
      await sleep(1500);
      expect(r.received).toHaveLength(1);
      expect(r.received[0]!.json.data.order.id).toBe(m.order.id);

      // musicLead is also in Sports so the owner can remove them from Music without it being their last team.
      await addTeamMember(w.org.id, w.sports.id, w.owner.token, w.musicLead.user.id, "member");
      expectStatus(await del(`${membersPath(w.org.id, w.music.id)}/${w.musicLead.user.id}`, w.owner.token), 204);
      await buy(music.event.id, music.tt.id, 1, buyer.token);
      await sleep(2000);
      expect(r.received).toHaveLength(1);
    } finally {
      await r.close();
    }
  });
});

