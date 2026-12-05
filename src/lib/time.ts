/**
 * Timestamp formatting (R6, DECISIONS D5). Every timestamp in a response is
 * UTC ISO 8601 with a `Z` suffix.
 */

/** Event and sales-window times: `YYYY-MM-DDTHH:MM:SSZ`. */
export function isoSeconds(d: Date): string;
export function isoSeconds(d: Date | null): string | null;
export function isoSeconds(d: Date | null): string | null {
  return d === null ? null : d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Record times (`created_at`, `expires_at`, …): `YYYY-MM-DDTHH:MM:SS.sssZ`. */
export function isoMillis(d: Date): string;
export function isoMillis(d: Date | null): string | null;
export function isoMillis(d: Date | null): string | null {
  return d === null ? null : d.toISOString();
}
