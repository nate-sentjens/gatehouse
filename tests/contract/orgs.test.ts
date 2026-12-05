// F3: orgs, members, roles and the permission matrix. R17–R27, R39–R47.
import { describe, expect, it } from "vitest";
import { del, expectError, get, patch, post, uniq } from "./lib/client";
import { byStatus, race } from "./lib/race";
import {
  addMember,
  CARD_OK,
  createOrder,
  expectStatus,
  newEvent,
  newOrg,
  newTicketType,
  newUser,
  orgWithRoles,
  pay,
  publishedEvent,
} from "./fixtures";

const slugOf = (p = "s") => uniq(p).toLowerCase().replace(/_/g, "-").slice(0, 40);
const membersOf = async (orgId: string, token: string) => {
  const res = await get(`/api/orgs/${orgId}/members?limit=100`, token);
  expectStatus(res, 200);
  return res.body.items as { user: any; role: string }[];
};

describe("F3 orgs", () => {
  it("R39: POST /api/orgs returns 201 {org}; the creator becomes owner", async () => {
    const u = await newUser();
    const slug = slugOf();
    const res = await post("/api/orgs", { name: "Acme Events", slug }, u.token);
    expectStatus(res, 201);
    expect(Object.keys(res.body)).toEqual(["org"]);
    expect(res.body.org).toMatchObject({ name: "Acme Events", slug });
    expect(res.body.org.id).toBeTypeOf("string");
    const members = await membersOf(res.body.org.id, u.token);
    expect(members).toHaveLength(1);
    expect(members[0]!.user.id).toBe(u.user.id);
    expect(members[0]!.role).toBe("owner");
  });

  it("R39: create org requires auth and valid fields", async () => {
    expectError(await post("/api/orgs", { name: "X", slug: slugOf() }), 401, "unauthenticated");
    const u = await newUser();
    expectError(await post("/api/orgs", { slug: slugOf() }, u.token), 400, "validation_error");
    expectError(await post("/api/orgs", { name: "X" }, u.token), 400, "validation_error");
    expectError(await post("/api/orgs", { name: 5, slug: slugOf() }, u.token), 400, "validation_error");
    expectError(
      await post("/api/orgs", { name: "n".repeat(10_000), slug: slugOf() }, u.token),
      400,
      "validation_error",
    );
  });

  it("R40: slugs are lowercase letters, digits and hyphens, 3 to 40 characters", async () => {
    const u = await newUser();
    for (const bad of ["ab", "AB-cd-ef", "has_underscore", "has space", "émoji-slug", "x".repeat(41), "a.b.c"]) {
      expectError(await post("/api/orgs", { name: "X", slug: bad }, u.token), 400, "validation_error");
    }
    const base = slugOf("ok");
    expectStatus(await post("/api/orgs", { name: "X", slug: `${base}`.slice(0, 40) }, u.token), 201);
    const three = Math.random().toString(36).slice(2, 5).replace(/[^a-z0-9]/g, "a").padEnd(3, "0");
    const r3 = await post("/api/orgs", { name: "X", slug: three }, u.token);
    expect([201, 409]).toContain(r3.status); // 3 chars is valid; may already be taken
    const forty = (slugOf("f") + "-".repeat(40)).slice(0, 39) + "z";
    expectStatus(await post("/api/orgs", { name: "X", slug: forty }, u.token), 201);
  });

  it("R40: duplicate slug is 409 slug_taken", async () => {
    const a = await newUser();
    const b = await newUser();
    const slug = slugOf();
    expectStatus(await post("/api/orgs", { name: "A", slug }, a.token), 201);
    expectError(await post("/api/orgs", { name: "B", slug }, b.token), 409, "slug_taken");
  });

  it("R40: concurrent creates with one slug produce exactly one org", async () => {
    const u = await newUser();
    const slug = slugOf("race");
    const res = await race(15, (i) => post("/api/orgs", { name: `R${i}`, slug }, u.token));
    const counts = byStatus(res);
    expect(counts[201], JSON.stringify(counts)).toBe(1);
    expect(counts[409], JSON.stringify(counts)).toBe(14);
  });

  it("R41: GET /api/orgs lists the caller's orgs, each with the caller's role", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const ownerList = await get("/api/orgs", owner.token);
    expectStatus(ownerList, 200);
    expect(ownerList.body.next_cursor).toBeNull();
    const asOwner = ownerList.body.items.find((o: any) => o.id === org.id);
    expect(asOwner).toMatchObject({ id: org.id, slug: org.slug, name: org.name, role: "owner" });
    const staffList = await get("/api/orgs", staff.token);
    expect(staffList.body.items.find((o: any) => o.id === org.id)?.role).toBe("staff");
    const outsiderList = await get("/api/orgs", outsider.token);
    expect(outsiderList.body.items.find((o: any) => o.id === org.id)).toBeUndefined();
    expectError(await get("/api/orgs"), 401, "unauthenticated");
  });

  it("R42: GET /api/orgs/{orgId} returns 200 {org} to members, 404 otherwise", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const res = await get(`/api/orgs/${org.id}`, owner.token);
    expectStatus(res, 200);
    expect(Object.keys(res.body)).toEqual(["org"]);
    expect(res.body.org).toMatchObject({ id: org.id, name: org.name, slug: org.slug });
    expectStatus(await get(`/api/orgs/${org.id}`, staff.token), 200);
    expectError(await get(`/api/orgs/${org.id}`, outsider.token), 404, "not_found");
    expectError(await get("/api/orgs/00000000-0000-4000-8000-000000000000", owner.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}`), 401, "unauthenticated");
  });

  it("R43: GET members returns a paginated list of {user, role} to members", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const res = await get(`/api/orgs/${org.id}/members`, staff.token);
    expectStatus(res, 200);
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items).toHaveLength(2);
    for (const m of res.body.items) {
      expect(Object.keys(m).sort()).toEqual(["role", "user"]);
      for (const k of Object.keys(m.user)) expect(k).not.toMatch(/password|hash|token/i);
    }
    const byId = Object.fromEntries(res.body.items.map((m: any) => [m.user.id, m.role]));
    expect(byId).toEqual({ [owner.user.id]: "owner", [staff.user.id]: "staff" });
    expectError(await get(`/api/orgs/${org.id}/members`, outsider.token), 404, "not_found");
    const p = await get(`/api/orgs/${org.id}/members?limit=1`, owner.token);
    expect(p.body.items).toHaveLength(1);
    expect(p.body.next_cursor).toBeTypeOf("string");
  });

  it("R44: owner adds a member: 201 {user, role}", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    const newbie = await newUser();
    const res = await post(`/api/orgs/${org.id}/members`, { email: newbie.email, role: "staff" }, owner.token);
    expectStatus(res, 201);
    expect(Object.keys(res.body).sort()).toEqual(["role", "user"]);
    expect(res.body.role).toBe("staff");
    expect(res.body.user.id).toBe(newbie.user.id);
    const co = await newUser();
    const asOwner = await post(`/api/orgs/${org.id}/members`, { email: co.email.toUpperCase(), role: "owner" }, owner.token);
    expectStatus(asOwner, 201);
    expect(asOwner.body.role).toBe("owner");
  });

  it("R44: adding an unknown email is 404; an existing member is 409 already_member whatever the role", async () => {
    const { owner, staff, org } = await orgWithRoles();
    expectError(
      await post(`/api/orgs/${org.id}/members`, { email: `${uniq("none")}@example.com`, role: "staff" }, owner.token),
      404,
      "not_found",
    );
    expectError(
      await post(`/api/orgs/${org.id}/members`, { email: staff.email, role: "staff" }, owner.token),
      409,
      "already_member",
    );
    expectError(
      await post(`/api/orgs/${org.id}/members`, { email: staff.email, role: "owner" }, owner.token),
      409,
      "already_member",
    );
    expectError(
      await post(`/api/orgs/${org.id}/members`, { email: owner.email, role: "staff" }, owner.token),
      409,
      "already_member",
    );
  });

  it("R44: add member validates role and email", async () => {
    const { owner, outsider, org } = await orgWithRoles();
    for (const body of [
      { email: outsider.email, role: "admin" },
      { email: outsider.email },
      { role: "staff" },
      { email: 1, role: "staff" },
    ]) {
      expectError(await post(`/api/orgs/${org.id}/members`, body, owner.token), 400, "validation_error");
    }
  });

  it("R44: concurrent adds of the same user produce exactly one membership", async () => {
    const owner = await newUser();
    const org = await newOrg(owner.token);
    const target = await newUser();
    const res = await race(10, (i) =>
      post(`/api/orgs/${org.id}/members`, { email: target.email, role: i % 2 ? "owner" : "staff" }, owner.token),
    );
    const counts = byStatus(res);
    expect(counts[201], JSON.stringify(counts)).toBe(1);
    expect(counts[409], JSON.stringify(counts)).toBe(9);
    const members = await membersOf(org.id, owner.token);
    expect(members.filter((m) => m.user.id === target.user.id)).toHaveLength(1);
  });

  it("R45: PATCH member role returns 200 {user, role}", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const res = await patch(`/api/orgs/${org.id}/members/${staff.user.id}`, { role: "owner" }, owner.token);
    expectStatus(res, 200);
    expect(res.body.role).toBe("owner");
    expect(res.body.user.id).toBe(staff.user.id);
    const back = await patch(`/api/orgs/${org.id}/members/${staff.user.id}`, { role: "staff" }, owner.token);
    expectStatus(back, 200);
    expect(back.body.role).toBe("staff");
  });

  it("R45: PATCH for a non-member is 404; bad role is 400", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    expectError(
      await patch(`/api/orgs/${org.id}/members/${outsider.user.id}`, { role: "staff" }, owner.token),
      404,
      "not_found",
    );
    expectError(
      await patch(`/api/orgs/${org.id}/members/00000000-0000-4000-8000-000000000000`, { role: "staff" }, owner.token),
      404,
      "not_found",
    );
    expectError(
      await patch(`/api/orgs/${org.id}/members/${staff.user.id}`, { role: "boss" }, owner.token),
      400,
      "validation_error",
    );
    expectError(await patch(`/api/orgs/${org.id}/members/${staff.user.id}`, {}, owner.token), 400, "validation_error");
  });

  it("R46: DELETE member returns 204 and removes access", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const res = await del(`/api/orgs/${org.id}/members/${staff.user.id}`, owner.token);
    expect(res.status).toBe(204);
    const members = await membersOf(org.id, owner.token);
    expect(members.map((m) => m.user.id)).toEqual([owner.user.id]);
    expectError(await get(`/api/orgs/${org.id}`, staff.token), 404, "not_found");
    expectError(await del(`/api/orgs/${org.id}/members/${staff.user.id}`, owner.token), 404, "not_found");
  });

  it("R47: removing or demoting the last owner is 409 last_owner", async () => {
    const { owner, org } = await orgWithRoles();
    expectError(
      await patch(`/api/orgs/${org.id}/members/${owner.user.id}`, { role: "staff" }, owner.token),
      409,
      "last_owner",
    );
    expectError(await del(`/api/orgs/${org.id}/members/${owner.user.id}`, owner.token), 409, "last_owner");
    const members = await membersOf(org.id, owner.token);
    expect(members.find((m) => m.user.id === owner.user.id)?.role).toBe("owner");
  });

  it("R47: with two owners, one can step down", async () => {
    const owner = await newUser();
    const co = await newUser();
    const org = await newOrg(owner.token);
    await addMember(org.id, owner.token, co.email, "owner");
    expectStatus(await patch(`/api/orgs/${org.id}/members/${owner.user.id}`, { role: "staff" }, owner.token), 200);
    const owners = (await membersOf(org.id, co.token)).filter((m) => m.role === "owner");
    expect(owners.map((m) => m.user.id)).toEqual([co.user.id]);
  });

  it("R47: two owners demoting each other at the same moment leaves one owner", async () => {
    for (let round = 0; round < 3; round++) {
      const a = await newUser();
      const b = await newUser();
      const org = await newOrg(a.token);
      await addMember(org.id, a.token, b.email, "owner");
      const [ra, rb] = await race(2, (i) =>
        i === 0
          ? patch(`/api/orgs/${org.id}/members/${b.user.id}`, { role: "staff" }, a.token)
          : patch(`/api/orgs/${org.id}/members/${a.user.id}`, { role: "staff" }, b.token),
      );
      const statuses = [ra!.status, rb!.status].sort();
      // Exactly one demotion wins; the loser is either last_owner (409) or, having
      // lost its owner role first, forbidden (403).
      expect(statuses.filter((s) => s === 200), JSON.stringify(statuses)).toHaveLength(1);
      expect(statuses.every((s) => s < 500)).toBe(true);
      const loser = ra!.status === 200 ? rb! : ra!;
      expect([403, 409]).toContain(loser.status);
      if (loser.status === 409) expectError(loser, 409, "last_owner");
      const winnerToken = ra!.status === 200 ? a.token : b.token;
      const owners = (await membersOf(org.id, winnerToken)).filter((m) => m.role === "owner");
      expect(owners).toHaveLength(1);
    }
  });

  it("R47: two owners removing each other at the same moment leaves one owner", async () => {
    const a = await newUser();
    const b = await newUser();
    const org = await newOrg(a.token);
    await addMember(org.id, a.token, b.email, "owner");
    const res = await race(2, (i) =>
      i === 0 ? del(`/api/orgs/${org.id}/members/${b.user.id}`, a.token) : del(`/api/orgs/${org.id}/members/${a.user.id}`, b.token),
    );
    expect(res.filter((r) => r.status === 204)).toHaveLength(1);
    expect(res.every((r) => r.status < 500)).toBe(true);
    const survivor = res[0]!.status === 204 ? a : b;
    const owners = (await membersOf(org.id, survivor.token)).filter((m) => m.role === "owner");
    expect(owners).toHaveLength(1);
  });
});

describe("F3 roles and permissions", () => {
  it("R17: any user can create an org and has exactly one role in it", async () => {
    const { owner, staff, org } = await orgWithRoles();
    expectStatus(await patch(`/api/orgs/${org.id}/members/${staff.user.id}`, { role: "owner" }, owner.token), 200);
    const members = await membersOf(org.id, owner.token);
    expect(members.filter((m) => m.user.id === staff.user.id)).toEqual([
      expect.objectContaining({ role: "owner" }),
    ]);
    const anyone = await newUser();
    await newOrg(anyone.token);
  });

  it("R18: owner and staff view the org, its events (including drafts) and orders; attendees get 404", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const draft = await newEvent(org.id, owner.token);
    for (const t of [owner.token, staff.token]) {
      expectStatus(await get(`/api/orgs/${org.id}`, t), 200);
      const list = await get(`/api/orgs/${org.id}/events`, t);
      expectStatus(list, 200);
      expect(list.body.items.map((e: any) => e.id)).toContain(draft.id);
      expectStatus(await get(`/api/orgs/${org.id}/events/${draft.id}`, t), 200);
      expectStatus(await get(`/api/orgs/${org.id}/orders`, t), 200);
    }
    expectError(await get(`/api/orgs/${org.id}`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/events`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/events/${draft.id}`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/orders`, outsider.token), 404, "not_found");
  });

  it("R19: owner and staff create, edit and publish events and ticket types; attendees get 404", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const ev = await newEvent(org.id, staff.token);
    expectStatus(await patch(`/api/orgs/${org.id}/events/${ev.id}`, { title: "Renamed" }, staff.token), 200);
    const tt = await newTicketType(org.id, ev.id, staff.token);
    expectStatus(
      await patch(`/api/orgs/${org.id}/events/${ev.id}/ticket-types/${tt.id}`, { name: "VIP" }, staff.token),
      200,
    );
    expectStatus(await post(`/api/orgs/${org.id}/events/${ev.id}/publish`, undefined, staff.token), 200);
    await newEvent(org.id, owner.token);
    expectError(
      await post(`/api/orgs/${org.id}/events`, { title: "x" }, outsider.token),
      404,
      "not_found",
    );
    expectError(await patch(`/api/orgs/${org.id}/events/${ev.id}`, { title: "Hack" }, outsider.token), 404, "not_found");
    expectError(
      await post(`/api/orgs/${org.id}/events/${ev.id}/ticket-types`, { name: "x", price_cents: 1, quantity: 1 }, outsider.token),
      404,
      "not_found",
    );
  });

  it("R20: only owners cancel events (staff 403 forbidden, attendees 404)", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expectError(await post(`/api/orgs/${org.id}/events/${ev.id}/cancel`, undefined, staff.token), 403, "forbidden");
    expectError(await post(`/api/orgs/${org.id}/events/${ev.id}/cancel`, undefined, outsider.token), 404, "not_found");
    const res = await post(`/api/orgs/${org.id}/events/${ev.id}/cancel`, undefined, owner.token);
    expectStatus(res, 200);
    expect(res.body.event.status).toBe("cancelled");
  });

  it("R21: owner and staff check in, view attendees and export CSV; attendees get 404", async () => {
    const { owner, staff, outsider, org, event } = await publishedEvent();
    for (const t of [owner.token, staff.token]) {
      expectStatus(await get(`/api/orgs/${org.id}/events/${event.id}/attendees`, t), 200);
      const csv = await get(`/api/orgs/${org.id}/events/${event.id}/attendees.csv`, t);
      expectStatus(csv, 200);
      // Unknown code: allowed to try, so 404 for the code rather than 403.
      expectError(await post(`/api/orgs/${org.id}/events/${event.id}/check-in`, { code: "nope-unknown" }, t), 404, "not_found");
    }
    expectError(await get(`/api/orgs/${org.id}/events/${event.id}/attendees`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/events/${event.id}/attendees.csv`, outsider.token), 404, "not_found");
    expectError(
      await post(`/api/orgs/${org.id}/events/${event.id}/check-in`, { code: "x" }, outsider.token),
      404,
      "not_found",
    );
  });

  it("R22: only owners issue refunds and view the ledger (staff 403)", async () => {
    const { owner, staff, outsider, org, event, tt } = await publishedEvent();
    const created = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const paid = await pay(created.body.order.id, outsider.token, CARD_OK);
    expectStatus(paid, 200);
    const ticketIds = paid.body.tickets.map((t: any) => t.id);
    expectStatus(await get(`/api/orgs/${org.id}/ledger`, owner.token), 200);
    expectError(await get(`/api/orgs/${org.id}/ledger`, staff.token), 403, "forbidden");
    expectError(await get(`/api/orgs/${org.id}/ledger`, outsider.token), 404, "not_found");
    const staffRefund = await post(
      `/api/orgs/${org.id}/orders/${created.body.order.id}/refunds`,
      { ticket_ids: ticketIds },
      staff.token,
    );
    // Idempotency-Key omitted on purpose: 403 must win over 400 (R13).
    expectError(staffRefund, 403, "forbidden");
  });

  it("R23: only owners manage members and webhooks (staff 403, attendees 404)", async () => {
    const { owner, staff, outsider, org } = await orgWithRoles();
    const extra = await newUser();
    expectError(await post(`/api/orgs/${org.id}/members`, { email: extra.email, role: "staff" }, staff.token), 403, "forbidden");
    expectError(await patch(`/api/orgs/${org.id}/members/${owner.user.id}`, { role: "staff" }, staff.token), 403, "forbidden");
    expectError(await del(`/api/orgs/${org.id}/members/${owner.user.id}`, staff.token), 403, "forbidden");
    expectError(await get(`/api/orgs/${org.id}/webhooks`, staff.token), 403, "forbidden");
    expectError(
      await post(`/api/orgs/${org.id}/webhooks`, { url: "https://example.com/hook", events: ["order.paid"] }, staff.token),
      403,
      "forbidden",
    );
    expectError(await get(`/api/orgs/${org.id}/webhooks`, outsider.token), 404, "not_found");
    expectStatus(await get(`/api/orgs/${org.id}/webhooks`, owner.token), 200);
  });

  it("R24: anyone views published events; any user buys tickets", async () => {
    const { event, tt, owner, staff, outsider, org } = await publishedEvent({ quantity: 10 });
    expectStatus(await get(`/api/events/${event.id}`), 200);
    const listed = await get(`/api/events?limit=100&org=${encodeURIComponent(org.slug)}`);
    expectStatus(listed, 200);
    expect(listed.body.items.map((e: any) => e.id)).toContain(event.id);
    for (const u of [owner, staff, outsider]) {
      const res = await createOrder(event.id, u.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
      expectStatus(res, 201);
    }
  });

  it("R25: buyers see their own orders; org owner/staff see all orders for org events; others get 404", async () => {
    const { owner, staff, outsider, event, tt } = await publishedEvent();
    const created = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const id = created.body.order.id;
    for (const t of [outsider.token, owner.token, staff.token]) {
      const res = await get(`/api/orders/${id}`, t);
      expectStatus(res, 200);
      expect(res.body.order.id).toBe(id);
    }
    const stranger = await newUser();
    expectError(await get(`/api/orders/${id}`, stranger.token), 404, "not_found");
    const otherOrgOwner = await newUser();
    await newOrg(otherOrgOwner.token);
    expectError(await get(`/api/orders/${id}`, otherOrgOwner.token), 404, "not_found");
    expectError(await get(`/api/orders/${id}`), 401, "unauthenticated");
  });

  it("R26: owner/staff paying or cancelling someone else's org order get 403; anyone else 404", async () => {
    const { owner, staff, outsider, event, tt } = await publishedEvent();
    const created = await createOrder(event.id, outsider.token, [{ ticket_type_id: tt.id, quantity: 1 }]);
    expectStatus(created, 201);
    const id = created.body.order.id;
    const stranger = await newUser();
    for (const t of [owner.token, staff.token]) {
      expectError(await pay(id, t), 403, "forbidden");
      expectError(await post(`/api/orders/${id}/cancel`, undefined, t), 403, "forbidden");
    }
    expectError(await pay(id, stranger.token), 404, "not_found");
    expectError(await post(`/api/orders/${id}/cancel`, undefined, stranger.token), 404, "not_found");
    // The buyer still can.
    expectStatus(await pay(id, outsider.token), 200);
  });

  it("R27: a member forbidden from an action gets 403 forbidden; a non-member gets 404", async () => {
    const { staff, outsider, org } = await orgWithRoles();
    expectError(await get(`/api/orgs/${org.id}/ledger`, staff.token), 403, "forbidden");
    expectError(await get(`/api/orgs/${org.id}/ledger`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/members`, outsider.token), 404, "not_found");
    expectError(await get(`/api/orgs/${org.id}/webhooks`, outsider.token), 404, "not_found");
  });
});
