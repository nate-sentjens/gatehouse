import type { Queryable } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { isUuid } from "./orgs.js";
import { isoMillis } from "./time.js";

/**
 * Teams (delta-1: R159–R171; D29, D30). Tree reads are recursive CTEs over
 * `teams.parent_team_id`. Callers that change the tree or team membership
 * hold the org row lock, so the tree can't change under these reads.
 */

/** R163: a root team is level 1; teams nest up to 5 levels. */
export const MAX_TEAM_DEPTH = 5;

/** Guard against runaway recursion; the depth rule keeps real trees far below. */
const RECURSION_CAP = 32;

export type TeamRole = "lead" | "member";

export interface TeamRow {
  id: string;
  org_id: string;
  name: string;
  parent_team_id: string | null;
  created_at: Date;
}

export const TEAM_COLUMNS = "t.id, t.org_id, t.name, t.parent_team_id, t.created_at";

/** `team` shape (SPEC §2.6, delta-1). */
export function teamView(row: TeamRow) {
  return {
    id: row.id,
    org_id: row.org_id,
    name: row.name,
    parent_team_id: row.parent_team_id,
    created_at: isoMillis(row.created_at),
  };
}

/** R165: a team of this org, else 404 (other orgs, unknown and malformed ids alike). */
export async function loadTeam(db: Queryable, orgId: string, teamId: string): Promise<TeamRow> {
  if (!isUuid(teamId)) throw errors.notFound("Team not found");
  const { rows } = await db.query<TeamRow>(
    `SELECT ${TEAM_COLUMNS} FROM teams t WHERE t.id = $1 AND t.org_id = $2`,
    [teamId, orgId],
  );
  const team = rows[0];
  if (!team) throw errors.notFound("Team not found");
  return team;
}

/** Ids of `teamId` and its ancestors, nearest first (index 0 is the team). */
export async function ancestorIds(db: Queryable, teamId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `WITH RECURSIVE up (id, parent_team_id, lvl) AS (
       SELECT id, parent_team_id, 1 FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, t.parent_team_id, up.lvl + 1
         FROM teams t JOIN up ON t.id = up.parent_team_id
        WHERE up.lvl < ${RECURSION_CAP}
     )
     SELECT id FROM up ORDER BY lvl`,
    [teamId],
  );
  return rows.map((r) => r.id);
}

/** Ids of the subtree of `teamId` (the team plus all descendants). */
export async function subtreeIds(db: Queryable, teamId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `WITH RECURSIVE down (id, lvl) AS (
       SELECT id, 1 FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, down.lvl + 1
         FROM teams t JOIN down ON t.parent_team_id = down.id
        WHERE down.lvl < ${RECURSION_CAP}
     )
     SELECT id FROM down`,
    [teamId],
  );
  return rows.map((r) => r.id);
}

/** Levels in the subtree of `teamId`: 1 for a leaf. */
export async function subtreeHeight(db: Queryable, teamId: string): Promise<number> {
  const { rows } = await db.query<{ h: number }>(
    `WITH RECURSIVE down (id, lvl) AS (
       SELECT id, 1 FROM teams WHERE id = $1
       UNION ALL
       SELECT t.id, down.lvl + 1
         FROM teams t JOIN down ON t.parent_team_id = down.id
        WHERE down.lvl < ${RECURSION_CAP}
     )
     SELECT max(lvl)::int AS h FROM down`,
    [teamId],
  );
  return rows[0]?.h ?? 1;
}

/** The user's role in each of the given teams (missing = not a member). */
async function rolesIn(
  db: Queryable,
  userId: string,
  teamIds: string[],
): Promise<Map<string, TeamRole>> {
  if (teamIds.length === 0) return new Map();
  const { rows } = await db.query<{ team_id: string; role: TeamRole }>(
    "SELECT team_id, role FROM team_members WHERE user_id = $1 AND team_id = ANY($2::uuid[])",
    [userId, teamIds],
  );
  return new Map(rows.map((r) => [r.team_id, r.role]));
}

/**
 * The teams on the path from `teamId` up to its root where `userId` is lead,
 * nearest first. Non-empty means the user may manage `teamId` (R159, R167).
 */
export async function ledAncestors(
  db: Queryable,
  userId: string,
  teamId: string,
): Promise<string[]> {
  const path = await ancestorIds(db, teamId);
  const roles = await rolesIn(db, userId, path);
  return path.filter((id) => roles.get(id) === "lead");
}

/** How many teams of the org the user belongs to (R168 first/last team). */
export async function teamCount(db: Queryable, orgId: string, userId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM team_members WHERE org_id = $1 AND user_id = $2",
    [orgId, userId],
  );
  return rows[0]!.n;
}

/** True when the user belongs to at least one team in the subtree of `rootId`. */
export async function inSubtree(db: Queryable, rootId: string, userId: string): Promise<boolean> {
  const ids = await subtreeIds(db, rootId);
  return (await rolesIn(db, userId, ids)).size > 0;
}

/**
 * D26, D29: a team reference in a body (`team_id`, `parent_team_id`) read
 * before the full body is validated, so 404 (not a team of the org) and 403
 * can come before other 400s (R13). A malformed id is 400. Returns the id,
 * null for an explicit null, undefined when the field is absent.
 */
export function rawTeamRef(body: unknown, field: string): string | null | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const value = (body as Record<string, unknown>)[field];
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || !isUuid(value)) {
    throw errors.validation(`${field} must be a team id or null`, [
      { path: field, message: "must be a team id or null" },
    ]);
  }
  // Postgres returns UUIDs in lowercase; compare like with like (R181, R182).
  return value.toLowerCase();
}
