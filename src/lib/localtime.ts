import { Temporal } from "temporal-polyfill";

/**
 * Event wall-clock times (R55–R59, D5). Pure functions: no I/O, no clock.
 */

/** Shape of an IANA zone name; rules out offsets like `+05:00` that Temporal also accepts. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/** R55: true for a time zone name the runtime's tz database knows. */
export function isValidTimeZone(name: string): boolean {
  if (!ZONE_NAME.test(name) || name.length > 64) return false;
  try {
    Temporal.Now.zonedDateTimeISO(name);
    return true;
  } catch {
    return false;
  }
}

export type LocalTimeResult =
  { ok: true; local: string; utc: Date } | { ok: false; reason: "malformed" | "nonexistent" };

/**
 * Resolve a wall-clock time (`YYYY-MM-DDTHH:MM[:SS]`, no offset) in `timeZone`.
 * - malformed or impossible calendar values (e.g. Feb 30) → `malformed` (400 validation_error)
 * - skipped by a DST jump → `nonexistent` (R58: 400 invalid_local_time)
 * - repeated by a DST fall-back → the earlier instant (R59)
 * `local` is the normalised echo: `YYYY-MM-DDTHH:MM`, seconds only if non-zero.
 * The caller must have validated `timeZone` with `isValidTimeZone`.
 */
export function resolveLocalTime(value: string, timeZone: string): LocalTimeResult {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!m) return { ok: false, reason: "malformed" };
  let pdt: Temporal.PlainDateTime;
  try {
    pdt = Temporal.PlainDateTime.from(
      {
        year: Number(m[1]),
        month: Number(m[2]),
        day: Number(m[3]),
        hour: Number(m[4]),
        minute: Number(m[5]),
        second: m[6] === undefined ? 0 : Number(m[6]),
      },
      { overflow: "reject" },
    );
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const zdt = pdt.toZonedDateTime(timeZone, { disambiguation: "earlier" });
  // In a DST gap, "earlier" shifts the wall-clock time; the round trip then differs.
  if (!zdt.toPlainDateTime().equals(pdt)) return { ok: false, reason: "nonexistent" };
  return { ok: true, local: formatLocal(pdt), utc: new Date(zdt.epochMilliseconds) };
}

function formatLocal(p: Temporal.PlainDateTime): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const base = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
  return p.second === 0 ? base : `${base}:${pad(p.second)}`;
}
