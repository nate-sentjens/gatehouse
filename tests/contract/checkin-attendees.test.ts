// F10: check-in and attendee list (R124–R128). Black box, written from SPEC.md.
import { describe, expect, it } from "vitest";
import { byStatus, race } from "./lib/race";
import { expectError, get, post } from "./lib/client";
import {
  buy,
  expectIsoZ,
  expectStatus,
  newEvent,
  newTicketType,
  newUser,
  publish,
  publishedEvent,
  refund,
} from "./fixtures";

const checkIn = (orgId: string, eventId: string, code: unknown, token?: string) =>
  post(`/api/orgs/${orgId}/events/${eventId}/check-in`, { code }, token);

describe("F10 check-in", () => {
  it("R124: a valid ticket becomes checked_in with checked_in_at", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const t = paid.tickets[0];
    expect(t.status).toBe("valid");
    const res = await checkIn(s.org.id, s.event.id, t.code, s.owner.token);
    expectStatus(res, 200);
    expect(res.body.ticket.id).toBe(t.id);
    expect(res.body.ticket.status).toBe("checked_in");
    expectIsoZ(res.body.ticket.checked_in_at);

    const order = await get(`/api/orders/${paid.order.id}`, buyer.token);
    expect(order.body.tickets[0].status).toBe("checked_in");
  });

  it("R124 R21: staff can check in", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expectStatus(await checkIn(s.org.id, s.event.id, paid.tickets[0].code, s.staff.token), 200);
  });

  it("R125: a second check-in returns 409 already_checked_in", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const code = paid.tickets[0].code;
    expectStatus(await checkIn(s.org.id, s.event.id, code, s.staff.token), 200);
    expectError(await checkIn(s.org.id, s.event.id, code, s.owner.token), 409, "already_checked_in");
  });

  it("R125: concurrent scans of the same code: exactly one 200", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const code = paid.tickets[0].code;
    const res = await race(10, (i) => checkIn(s.org.id, s.event.id, code, i % 2 ? s.owner.token : s.staff.token));
    const counts = byStatus(res);
    expect(counts[200]).toBe(1);
    expect(counts[409]).toBe(9);
    for (const r of res.filter((r) => r.status === 409)) expectError(r, 409, "already_checked_in");
  });

  it("R126: a void ticket returns 409 ticket_void", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[0].id], s.owner.token), 201);
    expectError(await checkIn(s.org.id, s.event.id, paid.tickets[0].code, s.staff.token), 409, "ticket_void");
  });

  it("R126: an unknown code returns 404", async () => {
    const s = await publishedEvent();
    expectError(await checkIn(s.org.id, s.event.id, "no-such-code-123456789012345", s.staff.token), 404, "not_found");
  });

  it("R126: a ticket for a different event of the same org returns 404", async () => {
    const s = await publishedEvent();
    const ev2 = await newEvent(s.org.id, s.owner.token, { title: "Other" });
    const tt2 = await newTicketType(s.org.id, ev2.id, s.owner.token);
    await publish(s.org.id, ev2.id, s.owner.token);
    const buyer = await newUser();
    const paid = await buy(ev2.id, tt2.id, 1, buyer.token);
    expectError(await checkIn(s.org.id, s.event.id, paid.tickets[0].code, s.staff.token), 404, "not_found");
    // Still valid at its own event.
    expectStatus(await checkIn(s.org.id, ev2.id, paid.tickets[0].code, s.staff.token), 200);
  });

  it("R124 R27: outsiders get 404, the ticket holder gets 404, no token 401", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    const paid = await buy(s.event.id, s.tt.id, 1, buyer.token);
    const code = paid.tickets[0].code;
    expectError(await checkIn(s.org.id, s.event.id, code, s.outsider.token), 404, "not_found");
    expectError(await checkIn(s.org.id, s.event.id, code, buyer.token), 404, "not_found");
    expectError(await checkIn(s.org.id, s.event.id, code), 401, "unauthenticated");
    // Nothing happened.
    expectStatus(await checkIn(s.org.id, s.event.id, code, s.staff.token), 200);
  });

  it("R124: missing or non-string code returns 400", async () => {
    const s = await publishedEvent();
    expectError(await post(`/api/orgs/${s.org.id}/events/${s.event.id}/check-in`, {}, s.staff.token), 400);
    expectError(await checkIn(s.org.id, s.event.id, 12345, s.staff.token), 400);
  });
});

describe("F10 attendees", () => {
  const attendees = (orgId: string, eventId: string, token?: string, query = "") =>
    get(`/api/orgs/${orgId}/events/${eventId}/attendees${query}`, token);

  it("R127: paginated list of tickets with holder and status, every status included", async () => {
    const s = await publishedEvent();
    const alice = await newUser({ name: "Alice Attendee" });
    const paid = await buy(s.event.id, s.tt.id, 3, alice.token);
    expectStatus(await checkIn(s.org.id, s.event.id, paid.tickets[0].code, s.staff.token), 200);
    expectStatus(await refund(s.org.id, paid.order.id, [paid.tickets[1].id], s.owner.token), 201);

    const res = await attendees(s.org.id, s.event.id, s.staff.token);
    expectStatus(res, 200);
    expect(res.body.next_cursor).toBeNull();
    expect(res.body.items).toHaveLength(3);
    const statuses = res.body.items.map((t: any) => t.status).sort();
    expect(statuses).toEqual(["checked_in", "valid", "void"]);
    for (const t of res.body.items) {
      expect(t.holder_email.toLowerCase()).toBe(alice.email.toLowerCase());
      expect(t.id).toBeTypeOf("string");
    }
    // Oldest first, matching ticket issue order.
    expect(res.body.items.map((t: any) => t.id)).toEqual(paid.tickets.map((t: any) => t.id));
  });

  it("R127 R14: limit and cursor page through attendees", async () => {
    const s = await publishedEvent();
    const buyer = await newUser();
    await buy(s.event.id, s.tt.id, 3, buyer.token);
    const p1 = await attendees(s.org.id, s.event.id, s.owner.token, "?limit=2");
    expectStatus(p1, 200);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.next_cursor).toBeTypeOf("string");
    const p2 = await attendees(s.org.id, s.event.id, s.owner.token, `?limit=2&cursor=${encodeURIComponent(p1.body.next_cursor)}`);
    expectStatus(p2, 200);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.next_cursor).toBeNull();
  });

  it("R128: ?q= matches a case-insensitive substring of name or email", async () => {
    const s = await publishedEvent();
    const marker = `zq${Date.now().toString(36)}`;
    const byName = await newUser({ name: `Bob ${marker.toUpperCase()} Smith` });
    const byEmail = await newUser({ email: `${marker}.mail@example.com` });
    const other = await newUser({ name: "Carol Unrelated" });
    for (const u of [byName, byEmail, other]) await buy(s.event.id, s.tt.id, 1, u.token);

    const res = await attendees(s.org.id, s.event.id, s.staff.token, `?q=${marker}`);
    expectStatus(res, 200);
    const emails = res.body.items.map((t: any) => t.holder_email.toLowerCase()).sort();
    expect(emails).toEqual([byName.email.toLowerCase(), byEmail.email.toLowerCase()].sort());

    const upper = await attendees(s.org.id, s.event.id, s.staff.token, `?q=${marker.toUpperCase()}`);
    expect(upper.body.items).toHaveLength(2);
  });

  it("R128: % and _ in ?q= are matched literally", async () => {
    const s = await publishedEvent();
    const special = await newUser({ name: "Deal 50%_off Fan" });
    const plain = await newUser({ name: "Deal 50 percent off" });
    await buy(s.event.id, s.tt.id, 1, special.token);
    await buy(s.event.id, s.tt.id, 1, plain.token);

    const res = await attendees(s.org.id, s.event.id, s.staff.token, `?q=${encodeURIComponent("%_")}`);
    expectStatus(res, 200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].holder_email.toLowerCase()).toBe(special.email.toLowerCase());

    const pct = await attendees(s.org.id, s.event.id, s.staff.token, `?q=${encodeURIComponent("50%")}`);
    expect(pct.body.items).toHaveLength(1);
  });

  it("R127 R27: outsiders get 404, no token 401", async () => {
    const s = await publishedEvent();
    expectError(await attendees(s.org.id, s.event.id, s.outsider.token), 404, "not_found");
    expectError(await attendees(s.org.id, s.event.id), 401, "unauthenticated");
  });
});
