import type { Queryable } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { type EventRow, loadOrgEvent } from "./events.js";
import { memberRole, type Role } from "./orgs.js";

/**
 * delta-1 (R172–R178, D25): the one definition of which events of an org a
 * member can see, and which they lead. Every event-scoped route and list goes
 * through this module; there are no route-level copies.
 *
 * - Owners see every event (R173). Staff in no team see every event (R174).
 * - Otherwise a user sees events with no team, or whose team is in the
 *   subtree of a team they belong to (R175). Never up or sideways.
 * - A user leads events whose team is in the subtree of a team where they are
 *   `lead` (R172). Nobody leads an event with no team.
 *
 * `eventScope` resolves the subtrees once per request with a recursive CTE;
 * lists then filter with `visibleEventSql` / `ledEventSql`, which take the
 * resolved ids as parameters.
 */
export interface EventScope {
  role: Role;
  /** Owner, or staff in no team: every event of the org. */
  seesAll: boolean;
  /** Team ids in the subtrees of the user's teams. */
  covered: string[];
  /** Team ids in the subtrees of teams the user leads. */
  led: string[];
}

/** R27, R12: 404 for non-members; otherwise the caller's scope in the org. */
export async function eventScope(
  db: Queryable,
  orgId: string,
  userId: string,
): Promise<EventScope> {
  const scope = await memberScope(db, orgId, userId);
  if (!scope) throw errors.notFound();
  return scope;
}

/** The caller's scope in the org, or null if they aren't a member of it. */
export async function memberScope(
  db: Queryable,
  orgId: string,
  userId: string,
): Promise<EventScope | null> {
  const role = await memberRole(db, orgId, userId);
  if (role === null) return null;
  // R173 (review #8): owners see everything; their teams change nothing, so
  // skip the team-tree query. Owner checks use `role`, never `led`.
  if (role === "owner") return scopeOf(role, []);
  const { rows } = await db.query<{ id: string; lead: boolean }>(
    `WITH RECURSIVE sub (id, lead, lvl) AS (
       SELECT team_id, role = 'lead', 1 FROM team_members WHERE org_id = $1 AND user_id = $2
       UNION ALL
       SELECT t.id, sub.lead, sub.lvl + 1
         FROM teams t JOIN sub ON t.parent_team_id = sub.id
        WHERE sub.lvl < 32
     )
     SELECT id, bool_or(lead) AS lead FROM sub GROUP BY id`,
    [orgId, userId],
  );
  return scopeOf(role, rows);
}

/** Pure part of the scope: owners and staff in no team see every event (R173, R174). */
export function scopeOf(role: Role, subtree: { id: string; lead: boolean }[]): EventScope {
  return {
    role,
    seesAll: role === "owner" || subtree.length === 0,
    covered: subtree.map((r) => r.id),
    led: subtree.filter((r) => r.lead).map((r) => r.id),
  };
}

/**
 * R25, R176: can this org member see the event, by id? Used where the route
 * reaches the event through something inside it (an order).
 */
export async function canSeeEventId(
  db: Queryable,
  scope: EventScope,
  eventId: string,
): Promise<boolean> {
  if (scope.seesAll) return true;
  const { rows } = await db.query<{ team_id: string | null }>(
    "SELECT team_id FROM events WHERE id = $1",
    [eventId],
  );
  return rows[0] !== undefined && canSeeTeam(scope, rows[0].team_id);
}

/** R172, R175: can the scope's user see (and, as staff, manage) an event of this team? */
export function canSeeTeam(scope: EventScope, teamId: string | null): boolean {
  return scope.seesAll || teamId === null || scope.covered.includes(teamId);
}

/** R172: does the user lead events of this team? Nobody leads an event with no team. */
export function leadsTeam(scope: EventScope, teamId: string | null): boolean {
  return teamId !== null && scope.led.includes(teamId);
}

/** R5 (lead powers): a lead of at least one team (D27: else 403 on lead-only routes). */
export function isLead(scope: EventScope): boolean {
  return scope.led.length > 0;
}

/**
 * R177: SQL predicate "the event is visible" for a list query. `column` is
 * the event's `team_id` column; `first` is the number of the first of the two
 * parameters it uses. Append `visibleEventParams(scope)` to the query params.
 */
export function visibleEventSql(column: string, first: number): string {
  return `($${first}::boolean OR ${column} IS NULL OR ${column} = ANY($${first + 1}::uuid[]))`;
}
export function visibleEventParams(scope: EventScope): [boolean, string[]] {
  return [scope.seesAll, scope.covered];
}

/** R184: SQL predicate "the caller leads the event"; one parameter, `ledEventParams`. */
export function ledEventSql(column: string, param: number): string {
  return `(${column} = ANY($${param}::uuid[]))`;
}
export function ledEventParams(scope: EventScope): [string[]] {
  return [scope.led];
}

/**
 * R176: an event of the org that the caller can see, else 404 (hidden events
 * are 404, never 403). `forUpdate` locks the event row.
 */
export async function loadVisibleEvent(
  db: Queryable,
  scope: EventScope,
  orgId: string,
  eventId: string,
  forUpdate = false,
): Promise<EventRow> {
  const event = await loadOrgEvent(db, orgId, eventId, forUpdate);
  if (!canSeeTeam(scope, event.team_id)) throw errors.notFound();
  return event;
}

/** R176: scope + visible event in one call, for routes that need only the event. */
export async function visibleOrgEvent(
  db: Queryable,
  orgId: string,
  userId: string,
  eventId: string,
): Promise<EventRow> {
  return loadVisibleEvent(db, await eventScope(db, orgId, userId), orgId, eventId);
}
