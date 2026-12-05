// F4: events, time zones, publishing, public listing (R28, R48–R62). Written from SPEC.md only.
import { describe, expect, it } from "vitest";
import { del, expectError, get, patch, post, uniq } from "./lib/client";
import {
  EVENT_BODY,
  expectIsoZ,
  expectStatus,
  listAll,
  newEvent,
  newOrg,
  newTicketType,
  newUser,
  orgWithRoles,
  publish,
  publishedEvent,
  sameInstant,
} from "./fixtures";

const evPath = (orgId: string, eventId = "") =>
  `/api/orgs/${orgId}/events${eventId ? `/${eventId}` : ""}`;

describe("F4 events", () => {
  it("R48: owner creates an event → 201 {event} with status draft and every spec field", async () => {
    const { owner, org } = await orgWithRoles();
    const res = await post(evPath(org.id), EVENT_BODY, owner.token);
    expectStatus(res, 201);
    const ev = res.body.event;
    expect(ev.id).toBeTypeOf("string");
    expect(ev.status).toBe("draft");
    expect(ev.title).toBe(EVENT_BODY.title);
    expect(ev.description).toBe(EVENT_BODY.description);
    expect(ev.timezone).toBe("America/Toronto");
    for (const f of ["starts_at_local", "ends_at_local", "starts_at", "ends_at", "cover_url"]) {
      expect(ev).toHaveProperty(f);
    }
    expect(ev.cover_url).toBeNull();
  });

  it("R48/R19: staff can create events; outsider gets 404; no token gets 401", async () => {
    const { staff, outsider, org } = await orgWithRoles();
    expectStatus(await post(evPath(org.id), EVENT_BODY, staff.token), 201);
    expectError(await post(evPath(org.id), EVENT_BODY, outsider.token), 404, "not_found");
    expectError(await post(evPath(org.id), EVENT_BODY), 401, "unauthenticated");
    expectError(await post(evPath(org.id), EVENT_BODY, "not-a-real-token-xxxxxxxxxxxx"), 401, "unauthenticated");
  });

  it("R48: validation — missing, wrong type, too long, unknown field → 400 validation_error", async () => {
    const { owner, org } = await orgWithRoles();
    const bad: Record<string, unknown>[] = [
      { ...EVENT_BODY, title: undefined },
      { ...EVENT_BODY, timezone: undefined },
      { ...EVENT_BODY, starts_at_local: undefined },
      { ...EVENT_BODY, ends_at_local: undefined },
      { ...EVENT_BODY, title: 123 },
      { ...EVENT_BODY, title: "x".repeat(100_000) },
      { ...EVENT_BODY, starts_at_local: 20270601 },
      { ...EVENT_BODY, unexpected_field: true },
    ];
    for (const body of bad) {
      expectError(await post(evPath(org.id), body, owner.token), 400, "validation_error");
    }
  });

  it("R49: member lists org events of every status, oldest first", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const draft = await newEvent(org.id, owner.token, { title: "draft" });
    const pub = await newEvent(org.id, owner.token, { title: "pub" });
    await newTicketType(org.id, pub.id, owner.token);
    await publish(org.id, pub.id, owner.token);
    const canc = await newEvent(org.id, owner.token, { title: "canc" });
    expectStatus(await post(`${evPath(org.id, canc.id)}/cancel`, undefined, owner.token), 200);

    const res = await get(evPath(org.id), staff.token);
    expectStatus(res, 200);
    expect(res.body).toHaveProperty("next_cursor");
    const ids = res.body.items.map((e: any) => e.id);
    expect(ids).toEqual([draft.id, pub.id, canc.id]);
    expect(res.body.items.map((e: any) => e.status)).toEqual(["draft", "published", "cancelled"]);
  });

  it("R50: member gets {event, ticket_types} for any status", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const tt = await newTicketType(org.id, ev.id, owner.token);
    const res = await get(evPath(org.id, ev.id), staff.token);
    expectStatus(res, 200);
    expect(res.body.event.id).toBe(ev.id);
    expect(res.body.event.status).toBe("draft");
    expect(Array.isArray(res.body.ticket_types)).toBe(true);
    expect(res.body.ticket_types.map((t: any) => t.id)).toEqual([tt.id]);
  });

  it("R18/R12: non-members get 404 on org event routes, including cross-tenant ids", async () => {
    const a = await orgWithRoles();
    const evA = await newEvent(a.org.id, a.owner.token);
    const b = await newUser();
    const orgB = await newOrg(b.token);
    // b is a member of orgB but not orgA
    expectError(await get(evPath(a.org.id), b.token), 404, "not_found");
    expectError(await get(evPath(a.org.id, evA.id), b.token), 404, "not_found");
    expectError(await patch(evPath(a.org.id, evA.id), { title: "hack" }, b.token), 404, "not_found");
    // org B's path with org A's event id
    expectError(await get(evPath(orgB.id, evA.id), b.token), 404, "not_found");
    expectError(await patch(evPath(orgB.id, evA.id), { title: "hack" }, b.token), 404, "not_found");
    expectError(await post(`${evPath(orgB.id, evA.id)}/publish`, undefined, b.token), 404, "not_found");
    expectError(await post(`${evPath(orgB.id, evA.id)}/cancel`, undefined, b.token), 404, "not_found");
    // unchanged
    const still = await get(evPath(a.org.id, evA.id), a.owner.token);
    expect(still.body.event.title).toBe(evA.title);
  });

  it("R50: unknown event id → 404 not_found", async () => {
    const { owner, org } = await orgWithRoles();
    expectError(await get(evPath(org.id, "00000000-0000-4000-8000-000000000000"), owner.token), 404, "not_found");
    expectError(await get(evPath(org.id, "nope"), owner.token), 404, "not_found");
  });

  it("R51: PATCH changes only the fields sent", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const res = await patch(evPath(org.id, ev.id), { title: "Renamed" }, staff.token);
    expectStatus(res, 200);
    expect(res.body.event.title).toBe("Renamed");
    expect(res.body.event.description).toBe(ev.description);
    expect(res.body.event.timezone).toBe(ev.timezone);
    expect(res.body.event.starts_at_local).toBe(ev.starts_at_local);
    sameInstant(res.body.event.starts_at, ev.starts_at);
    sameInstant(res.body.event.ends_at, ev.ends_at);
  });

  it("R51/R57: PATCH timezone keeps local times and recomputes UTC", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token); // 2027-06-01T19:00 Toronto (EDT) = 23:00Z
    sameInstant(ev.starts_at, "2027-06-01T23:00:00Z");
    const res = await patch(evPath(org.id, ev.id), { timezone: "Europe/London" }, owner.token);
    expectStatus(res, 200);
    expect(res.body.event.starts_at_local).toMatch(/^2027-06-01T19:00/);
    sameInstant(res.body.event.starts_at, "2027-06-01T18:00:00Z"); // BST = UTC+1
  });

  it("R51: PATCH validation → 400; outsider → 404", async () => {
    const { owner, outsider, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expectError(await patch(evPath(org.id, ev.id), { title: 42 }, owner.token), 400, "validation_error");
    expectError(await patch(evPath(org.id, ev.id), { timezone: "Mars/Olympus" }, owner.token), 400, "validation_error");
    expectError(await patch(evPath(org.id, ev.id), { bogus: 1 }, owner.token), 400, "validation_error");
    expectError(await patch(evPath(org.id, ev.id), { title: "x" }, outsider.token), 404, "not_found");
    expectError(await patch(evPath(org.id, ev.id), { title: "x" }), 401, "unauthenticated");
  });

  it("R60: PATCH that puts ends_at before starts_at → 400", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expectError(
      await patch(evPath(org.id, ev.id), { ends_at_local: "2027-06-01T18:00" }, owner.token),
      400,
      "validation_error",
    );
  });

  it("R52: publish without ticket types → 409 no_ticket_types", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expectError(await post(`${evPath(org.id, ev.id)}/publish`, undefined, owner.token), 409, "no_ticket_types");
    const after = await get(evPath(org.id, ev.id), owner.token);
    expect(after.body.event.status).toBe("draft");
  });

  it("R52/R19: staff publishes → 200 published; publishing again → 200, unchanged", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    await newTicketType(org.id, ev.id, owner.token);
    const first = await post(`${evPath(org.id, ev.id)}/publish`, undefined, staff.token);
    expectStatus(first, 200);
    expect(first.body.event.status).toBe("published");
    const second = await post(`${evPath(org.id, ev.id)}/publish`, undefined, staff.token);
    expectStatus(second, 200);
    expect(second.body.event).toEqual(first.body.event);
  });

  it("R53/R20: owner cancels → 200 cancelled; staff → 403 forbidden", async () => {
    const { owner, staff, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    expectError(await post(`${evPath(org.id, ev.id)}/cancel`, undefined, staff.token), 403, "forbidden");
    const res = await post(`${evPath(org.id, ev.id)}/cancel`, undefined, owner.token);
    expectStatus(res, 200);
    expect(res.body.event.status).toBe("cancelled");
  });

  it("R54: editing, publishing, cancelling a cancelled event, or adding/editing its ticket types → 409 event_cancelled", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const tt = await newTicketType(org.id, ev.id, owner.token);
    expectStatus(await post(`${evPath(org.id, ev.id)}/cancel`, undefined, owner.token), 200);
    const base = evPath(org.id, ev.id);
    expectError(await patch(base, { title: "again" }, owner.token), 409, "event_cancelled");
    expectError(await post(`${base}/publish`, undefined, owner.token), 409, "event_cancelled");
    expectError(await post(`${base}/cancel`, undefined, owner.token), 409, "event_cancelled");
    expectError(
      await post(`${base}/ticket-types`, { name: "late", price_cents: 100, quantity: 5 }, owner.token),
      409,
      "event_cancelled",
    );
    expectError(await patch(`${base}/ticket-types/${tt.id}`, { name: "renamed" }, owner.token), 409, "event_cancelled");
  });

  it("R28: there is no route to delete an event", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const res = await del(evPath(org.id, ev.id), owner.token);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expectStatus(await get(evPath(org.id, ev.id), owner.token), 200);
  });
});

describe("F4 time zones", () => {
  it("R55: unknown time zone → 400 validation_error", async () => {
    const { owner, org } = await orgWithRoles();
    for (const timezone of ["Mars/Olympus", "", "EST5EDT-nope", "America/Toront"]) {
      expectError(await post(evPath(org.id), { ...EVENT_BODY, timezone }, owner.token), 400, "validation_error");
    }
  });

  it("R56: local times must have no offset; malformed local times → 400 validation_error", async () => {
    const { owner, org } = await orgWithRoles();
    for (const starts_at_local of [
      "2027-06-01T19:00Z",
      "2027-06-01T19:00-04:00",
      "2027-06-01 19:00",
      "2027-13-01T19:00",
      "2027-02-30T19:00",
      "tomorrow",
    ]) {
      expectError(
        await post(evPath(org.id), { ...EVENT_BODY, starts_at_local }, owner.token),
        400,
        "validation_error",
      );
    }
  });

  it("R57/R6: responses include local times and UTC starts_at/ends_at with Z", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token, {
      starts_at_local: "2027-03-14T10:00",
      ends_at_local: "2027-03-14T12:00",
    });
    expect(ev.starts_at_local).toMatch(/^2027-03-14T10:00/);
    expect(ev.ends_at_local).toMatch(/^2027-03-14T12:00/);
    expectIsoZ(ev.starts_at);
    expectIsoZ(ev.ends_at);
    sameInstant(ev.starts_at, "2027-03-14T14:00:00Z"); // EDT after the jump
    sameInstant(ev.ends_at, "2027-03-14T16:00:00Z");
  });

  it("R58: a local time skipped by the DST jump → 400 invalid_local_time", async () => {
    const { owner, org } = await orgWithRoles();
    expectError(
      await post(
        evPath(org.id),
        { ...EVENT_BODY, starts_at_local: "2027-03-14T02:30", ends_at_local: "2027-03-14T05:00" },
        owner.token,
      ),
      400,
      "invalid_local_time",
    );
    const ev = await newEvent(org.id, owner.token);
    expectError(
      await patch(evPath(org.id, ev.id), { starts_at_local: "2027-03-14T02:30", ends_at_local: "2027-03-14T05:00" }, owner.token),
      400,
      "invalid_local_time",
    );
  });

  it("R59: an ambiguous local time (DST fall back) resolves to the earlier occurrence", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token, {
      starts_at_local: "2027-11-07T01:30",
      ends_at_local: "2027-11-07T03:00",
    });
    sameInstant(ev.starts_at, "2027-11-07T05:30:00Z"); // EDT (UTC−4), not EST 06:30Z
  });

  it("R60: ends_at must be after starts_at → 400", async () => {
    const { owner, org } = await orgWithRoles();
    expectError(
      await post(evPath(org.id), { ...EVENT_BODY, ends_at_local: EVENT_BODY.starts_at_local }, owner.token),
      400,
      "validation_error",
    );
    expectError(
      await post(evPath(org.id), { ...EVENT_BODY, ends_at_local: "2027-06-01T18:00" }, owner.token),
      400,
      "validation_error",
    );
  });
});

describe("F4 public routes", () => {
  it("R61: GET /api/events lists only published events, no auth needed", async () => {
    const { owner, org } = await orgWithRoles();
    const draft = await newEvent(org.id, owner.token, { title: "hidden draft" });
    const pub = await newEvent(org.id, owner.token, { title: "public" });
    await newTicketType(org.id, pub.id, owner.token);
    await publish(org.id, pub.id, owner.token);

    const res = await get(`/api/events?org=${org.slug}`);
    expectStatus(res, 200);
    expect(res.body).toHaveProperty("next_cursor");
    const ids = res.body.items.map((e: any) => e.id);
    expect(ids).toEqual([pub.id]);
    expect(ids).not.toContain(draft.id);
    expect(res.body.items[0].status).toBe("published");
  });

  it("R61: ?org= limits to one org; unknown slug → empty list", async () => {
    const a = await publishedEvent();
    const b = await publishedEvent();
    const listA = await listAll(`/api/events?org=${a.org.slug}`);
    expect(listA.map((e) => e.id)).toEqual([a.event.id]);
    expect(listA.map((e) => e.id)).not.toContain(b.event.id);
    const unknown = await get(`/api/events?org=${uniq("nope").toLowerCase().replace(/_/g, "-")}`);
    expectStatus(unknown, 200);
    expect(unknown.body).toEqual({ items: [], next_cursor: null });
  });

  it("R61: cancelled events drop out of the public list", async () => {
    const { owner, org, event } = await publishedEvent();
    expectStatus(await post(`${evPath(org.id, event.id)}/cancel`, undefined, owner.token), 200);
    const list = await listAll(`/api/events?org=${org.slug}`);
    expect(list).toEqual([]);
  });

  it("R62: GET /api/events/{id} → {event, ticket_types} for a published event, no auth", async () => {
    const { event, tt } = await publishedEvent();
    const res = await get(`/api/events/${event.id}`);
    expectStatus(res, 200);
    expect(res.body.event.id).toBe(event.id);
    expect(res.body.event.status).toBe("published");
    expect(res.body.ticket_types.map((t: any) => t.id)).toEqual([tt.id]);
  });

  it("R62: draft, cancelled and unknown events → 404 on public routes", async () => {
    const { owner, org } = await orgWithRoles();
    const draft = await newEvent(org.id, owner.token);
    expectError(await get(`/api/events/${draft.id}`), 404, "not_found");
    expectError(await get(`/api/events/${draft.id}`, owner.token), 404, "not_found");
    const { owner: o2, org: org2, event } = await publishedEvent();
    expectStatus(await post(`${evPath(org2.id, event.id)}/cancel`, undefined, o2.token), 200);
    expectError(await get(`/api/events/${event.id}`), 404, "not_found");
    expectError(await get("/api/events/00000000-0000-4000-8000-000000000000"), 404, "not_found");
  });
});
