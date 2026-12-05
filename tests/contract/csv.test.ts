// F13: attendee CSV import and export (R129–R135). Written from SPEC.md only.
import { describe, expect, it } from "vitest";
import { expectError, get, post } from "./lib/client";
import {
  buy,
  expectStatus,
  getRaw,
  listAll,
  newEvent,
  newTicketType,
  newUser,
  orgWithRoles,
  publishedEvent,
  refund,
  upload,
} from "./fixtures";

const importPath = (orgId: string, eventId: string) =>
  `/api/orgs/${orgId}/events/${eventId}/attendees/import`;
const exportPath = (orgId: string, eventId: string) =>
  `/api/orgs/${orgId}/events/${eventId}/attendees.csv`;
const attendeesPath = (orgId: string, eventId: string) =>
  `/api/orgs/${orgId}/events/${eventId}/attendees`;

function csvFile(text: string, filename = "attendees.csv") {
  return { bytes: text, filename, type: "text/csv" };
}

/** Minimal RFC 4180 parser (quoted fields, escaped quotes, CRLF or LF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function ledgerSummary(orgId: string, token: string) {
  const res = await get(`/api/orgs/${orgId}/ledger`, token);
  expectStatus(res, 200);
  return res.body.summary;
}

describe("F13 CSV import", () => {
  it("R129/R130: valid rows issue complimentary tickets → 200 {imported, errors}", async () => {
    const { owner, staff, org, event, tt } = await publishedEvent({ name: "VIP", quantity: 10, price_cents: 5000 });
    const before = await ledgerSummary(org.id, owner.token);
    const res = await upload(
      "POST",
      importPath(org.id, event.id),
      staff.token,
      csvFile(`email,name,ticket_type\nada@example.com,Ada Lovelace,VIP\ngrace@example.com,Grace Hopper,VIP\n`),
    );
    expectStatus(res, 200);
    expect(res.body.imported).toBe(2);
    expect(res.body.errors).toEqual([]);

    const attendees = await listAll(attendeesPath(org.id, event.id), owner.token);
    const emails = attendees.map((t: any) => t.holder_email);
    expect(emails).toEqual(expect.arrayContaining(["ada@example.com", "grace@example.com"]));
    for (const t of attendees) {
      expect(t.status).toBe("valid");
      expect(t.ticket_type_id).toBe(tt.id);
      expect(t.order_id ?? null).toBeNull();
    }
    // complimentary: no ledger entry, and inventory is used
    expect(await ledgerSummary(org.id, owner.token)).toEqual(before);
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.ticket_types.find((t: any) => t.id === tt.id).remaining).toBe(8);
  });

  it("R131: invalid rows are skipped and reported as {row, reason}; rows count data rows from 1", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA", quantity: 10 });
    const csv = [
      "email,name,ticket_type",
      "ok1@example.com,Okay One,GA", // row 1 valid
      "not-an-email,Bad Email,GA", // row 2
      "ok2@example.com,Unknown Type,NoSuchType", // row 3
      "ok3@example.com,,GA", // row 4 empty name
      "ok4@example.com,Okay Four,GA", // row 5 valid
    ].join("\n");
    const res = await upload("POST", importPath(org.id, event.id), owner.token, csvFile(csv));
    expectStatus(res, 200);
    expect(res.body.imported).toBe(2);
    const rows = res.body.errors.map((e: any) => e.row).sort((a: number, b: number) => a - b);
    expect(rows).toEqual([2, 3, 4]);
    for (const e of res.body.errors) expect(e.reason).toBeTypeOf("string");
    const attendees = await listAll(attendeesPath(org.id, event.id), owner.token);
    expect(attendees.map((t: any) => t.holder_email).sort()).toEqual(["ok1@example.com", "ok4@example.com"]);
  });

  it("R129: ticket_type matches a ticket type of this event only", async () => {
    const { owner, org, event } = await publishedEvent({ name: "Main" });
    const other = await newEvent(org.id, owner.token);
    await newTicketType(org.id, other.id, owner.token, { name: "OtherOnly" });
    const res = await upload(
      "POST",
      importPath(org.id, event.id),
      owner.token,
      csvFile("email,name,ticket_type\nx@example.com,X Person,OtherOnly\n"),
    );
    expectStatus(res, 200);
    expect(res.body.imported).toBe(0);
    expect(res.body.errors.map((e: any) => e.row)).toEqual([1]);
  });

  it("R129: UTF-8 names are kept", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA" });
    const res = await upload(
      "POST",
      importPath(org.id, event.id),
      owner.token,
      csvFile("email,name,ticket_type\nzoe@example.com,Zoë Ñúñez 東京,GA\n"),
    );
    expectStatus(res, 200);
    expect(res.body.imported).toBe(1);
    const attendees = await listAll(attendeesPath(org.id, event.id), owner.token);
    expect(attendees[0].holder_name ?? attendees[0].name).toBe("Zoë Ñúñez 東京");
  });

  it("R132: valid rows needing more than remaining → 409 sold_out and nothing is created", async () => {
    const { owner, org, event, tt } = await publishedEvent({ name: "Tiny", quantity: 2 });
    const csv = "email,name,ticket_type\na@example.com,A A,Tiny\nb@example.com,B B,Tiny\nc@example.com,C C,Tiny\n";
    expectError(await upload("POST", importPath(org.id, event.id), owner.token, csvFile(csv)), 409, "sold_out");
    expect(await listAll(attendeesPath(org.id, event.id), owner.token)).toEqual([]);
    const pub = await get(`/api/events/${event.id}`);
    expect(pub.body.ticket_types.find((t: any) => t.id === tt.id).remaining).toBe(2);
  });

  it("R133: a file over 1,048,576 bytes → 413 payload_too_large", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA", quantity: 1000 });
    const longName = "N".repeat(2100);
    const lines = ["email,name,ticket_type"];
    for (let i = 0; i < 520; i++) lines.push(`p${i}@example.com,${longName},GA`);
    const csv = lines.join("\n");
    expect(new TextEncoder().encode(csv).length).toBeGreaterThan(1_048_576);
    expectError(await upload("POST", importPath(org.id, event.id), owner.token, csvFile(csv)), 413, "payload_too_large");
    expect(await listAll(attendeesPath(org.id, event.id), owner.token)).toEqual([]);
  });

  it("R133: more than 1,000 data rows → 413 payload_too_large", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA", quantity: 5000 });
    const lines = ["email,name,ticket_type"];
    for (let i = 0; i < 1001; i++) lines.push(`r${i}@example.com,Row ${i},GA`);
    expectError(
      await upload("POST", importPath(org.id, event.id), owner.token, csvFile(lines.join("\n"))),
      413,
      "payload_too_large",
    );
  });

  it("R133: exactly 1,000 data rows is accepted", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA", quantity: 1000 });
    const lines = ["email,name,ticket_type"];
    for (let i = 0; i < 1000; i++) lines.push(`k${i}@example.com,Row ${i},GA`);
    const res = await upload("POST", importPath(org.id, event.id), owner.token, csvFile(lines.join("\n")));
    expectStatus(res, 200);
    expect(res.body.imported).toBe(1000);
  });

  it("R129/R21: auth — no token 401, outsider 404, missing file field 400", async () => {
    const { owner, outsider, org, event } = await publishedEvent({ name: "GA" });
    const csv = csvFile("email,name,ticket_type\na@example.com,A,GA\n");
    expectError(await upload("POST", importPath(org.id, event.id), undefined, csv), 401, "unauthenticated");
    expectError(await upload("POST", importPath(org.id, event.id), outsider.token, csv), 404, "not_found");
    expectError(await upload("POST", importPath(org.id, event.id), owner.token, csv, "notfile"), 400, "validation_error");
    expectError(await post(importPath(org.id, event.id), { file: "x" }, owner.token), 400, "validation_error");
  });
});

describe("F13 CSV export", () => {
  it("R134: header, content type, and every ticket in every status", async () => {
    const { owner, org, event, tt } = await publishedEvent({ name: "GA", quantity: 20, price_cents: 1000 });
    const buyer = await newUser({ name: "Buyer Person" });
    const bought = await buy(event.id, tt.id, 2, buyer.token);
    const [t1, t2] = bought.tickets;
    expectStatus(await refund(org.id, bought.order.id, [t1.id], owner.token), 201);
    expectStatus(await post(`/api/orgs/${org.id}/events/${event.id}/check-in`, { code: t2.code }, owner.token), 200);
    expectStatus(
      await upload(
        "POST",
        importPath(org.id, event.id),
        owner.token,
        csvFile("email,name,ticket_type\ncomp@example.com,Comp Guest,GA\n"),
      ),
      200,
    );

    const res = await getRaw(exportPath(org.id, event.id), owner.token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type") ?? "").toMatch(/^text\/csv/);
    const rows = parseCsv(new TextDecoder().decode(res.bytes)).filter((r) => r.some((c) => c !== ""));
    // delta-2: R230 the export gains a `seat` column after `ticket_type`.
    expect(rows[0]).toEqual(["ticket_id", "email", "name", "ticket_type", "seat", "status", "checked_in_at"]);
    const data = rows.slice(1);
    expect(data).toHaveLength(3);
    const byId = new Map(data.map((r) => [r[0], r]));
    expect(byId.get(t1.id)?.[5]).toBe("void");
    expect(byId.get(t2.id)?.[5]).toBe("checked_in");
    expect(byId.get(t2.id)?.[6]).not.toBe("");
    expect(byId.get(t1.id)?.[6]).toBe("");
    expect(byId.get(t1.id)?.[4]).toBe(""); // delta-2: unseated → empty seat
    const comp = data.find((r) => r[1] === "comp@example.com");
    expect(comp?.[2]).toBe("Comp Guest");
    expect(comp?.[5]).toBe("valid");
    expect(data.every((r) => r[3] === "GA")).toBe(true);
  });

  it("R135: names cannot become spreadsheet formulas", async () => {
    const { owner, org, event } = await publishedEvent({ name: "GA", quantity: 20 });
    const evil = [
      '=HYPERLINK("http://evil.example","click")',
      "+cmd|' /C calc'!A0",
      "-2+3",
      "@SUM(1+1)",
    ];
    const csv =
      "email,name,ticket_type\n" +
      evil.map((n, i) => `evil${i}@example.com,"${n.replace(/"/g, '""')}",GA`).join("\n") +
      "\n";
    const imp = await upload("POST", importPath(org.id, event.id), owner.token, csvFile(csv));
    expectStatus(imp, 200);
    expect(imp.body.imported).toBe(4);

    const res = await getRaw(exportPath(org.id, event.id), owner.token);
    expect(res.status).toBe(200);
    const rows = parseCsv(new TextDecoder().decode(res.bytes)).slice(1).filter((r) => r.length > 1);
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      for (const cell of r) expect(cell).not.toMatch(/^[=+\-@\t\r]/);
      // the original text is still there
      expect(evil.some((n) => r[2].includes(n.slice(1)))).toBe(true);
    }
  });

  it("R134/R21: auth — no token 401, outsider 404, staff 200", async () => {
    const { staff, outsider, org, event } = await publishedEvent();
    expect((await getRaw(exportPath(org.id, event.id))).status).toBe(401);
    expect((await getRaw(exportPath(org.id, event.id), outsider.token)).status).toBe(404);
    expect((await getRaw(exportPath(org.id, event.id), staff.token)).status).toBe(200);
  });

  it("R134: an event with no tickets exports just the header", async () => {
    const { owner, org } = await orgWithRoles();
    const ev = await newEvent(org.id, owner.token);
    const res = await getRaw(exportPath(org.id, ev.id), owner.token);
    expect(res.status).toBe(200);
    const rows = parseCsv(new TextDecoder().decode(res.bytes)).filter((r) => r.some((c) => c !== ""));
    // delta-2: R230 `seat` column after `ticket_type`.
    expect(rows).toEqual([["ticket_id", "email", "name", "ticket_type", "seat", "status", "checked_in_at"]]);
  });
});
