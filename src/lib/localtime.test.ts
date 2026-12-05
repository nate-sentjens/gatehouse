import { describe, expect, it } from "vitest";
import { isValidTimeZone, resolveLocalTime } from "./localtime.js";

const utc = (v: string, tz = "America/Toronto") => {
  const r = resolveLocalTime(v, tz);
  return r.ok ? r.utc.toISOString() : r.reason;
};

describe("isValidTimeZone (R55)", () => {
  it("accepts IANA names", () => {
    for (const tz of [
      "America/Toronto",
      "Europe/London",
      "UTC",
      "America/Argentina/Buenos_Aires",
    ]) {
      expect(isValidTimeZone(tz), tz).toBe(true);
    }
  });
  it("rejects unknown names and offsets", () => {
    for (const tz of ["Mars/Olympus", "", "America/Toront", "EST5EDT-nope", "+05:00", "../etc"]) {
      expect(isValidTimeZone(tz), tz).toBe(false);
    }
  });
});

describe("resolveLocalTime (R56–R59)", () => {
  it("converts summer and winter times", () => {
    expect(utc("2027-06-01T19:00")).toBe("2027-06-01T23:00:00.000Z");
    expect(utc("2027-01-15T19:00")).toBe("2027-01-16T00:00:00.000Z");
    expect(utc("2027-06-01T19:00", "Europe/London")).toBe("2027-06-01T18:00:00.000Z");
  });
  it("R58: a time in the spring-forward gap is nonexistent", () => {
    expect(utc("2027-03-14T02:30")).toBe("nonexistent");
    expect(utc("2027-03-14T03:00")).toBe("2027-03-14T07:00:00.000Z");
  });
  it("R59: an ambiguous fall-back time resolves to the earlier instant", () => {
    expect(utc("2027-11-07T01:30")).toBe("2027-11-07T05:30:00.000Z");
  });
  it("rejects impossible or malformed values", () => {
    for (const v of [
      "2027-02-30T19:00",
      "2027-13-01T19:00",
      "2027-06-01T24:00",
      "2027-06-01 19:00",
      "x",
    ]) {
      expect(utc(v), v).toBe("malformed");
    }
  });
  it("echoes HH:MM, with seconds only when non-zero", () => {
    const a = resolveLocalTime("2027-06-01T19:00:00", "UTC");
    const b = resolveLocalTime("2027-06-01T19:00:05", "UTC");
    expect(a.ok && a.local).toBe("2027-06-01T19:00");
    expect(b.ok && b.local).toBe("2027-06-01T19:00:05");
  });
});
