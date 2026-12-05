import type { FastifyInstance } from "fastify";
import { type Tx, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import { isUuid, lockOrgRow, requireMember, type Role } from "../lib/orgs.js";
import {
  ancestorIds,
  inSubtree,
  ledAncestors,
  loadTeam,
  rawTeamRef,
  MAX_TEAM_DEPTH,
  subtreeHeight,
  subtreeIds,
  TEAM_COLUMNS,
  type TeamRole,
  type TeamRow,
  teamCount,
  teamView,
} from "../lib/teams.js";
import { type UserRow, userView } from "../lib/users.js";
import { addTeamMemberBody, createTeamBody, patchTeamBody } from "../schemas/index.js";

interface OrgParams {
  orgId: string;
}
interface TeamParams extends OrgParams {
  teamId: string;
}
interface TeamMemberParams extends TeamParams {
  userId: string;
}

type TeamMemberRow = UserRow & { role: TeamRole };
const teamMemberView = (r: TeamMemberRow) => ({ user: userView(r), role: r.role });

const tooDeep = () =>
  errors.badRequest("team_too_deep", `Teams nest at most ${MAX_TEAM_DEPTH} levels deep`);

/**
 * delta-1, F17: R159–R171. Every tree or membership change runs in one
 * transaction holding the org row lock (D30), so depth, cycle and first/last
 * team checks see a tree that can't change underneath them.
 */
export async function teamRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  /** Lock the org, then resolve the caller's org role (404 for non-members). */
  async function lockAsMember(tx: Tx, orgId: string, userId: string): Promise<Role> {
    await lockOrgRow(tx, orgId);
    return requireMember(tx, orgId, userId);
  }

  // R159, R163, R165 (D29: 404 → 400 malformed parent → 404 parent → 403 → 400 → team_too_deep)
  app.post<{ Params: OrgParams }>("/orgs/:orgId/teams", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const team = await withTx(pool, async (tx) => {
      const role = await lockAsMember(tx, orgId, userId);
      const parentId = rawTeamRef(req.body, "parent_team_id");
      const parent = parentId ? await loadTeam(tx, orgId, parentId) : null;
      if (role !== "owner") {
        // Root teams are owner-only; a child needs the lead of the parent or an ancestor.
        if (!parent || (await ledAncestors(tx, userId, parent.id)).length === 0) {
          throw errors.forbidden("You can't create a team here");
        }
      }
      const body = parseBody(createTeamBody, req.body);
      if (parent && (await ancestorIds(tx, parent.id)).length + 1 > MAX_TEAM_DEPTH) throw tooDeep();
      const { rows } = await tx.query<TeamRow>(
        `INSERT INTO teams AS t (org_id, parent_team_id, name) VALUES ($1, $2, $3)
         RETURNING ${TEAM_COLUMNS}`,
        [orgId, parent?.id ?? null, body.name],
      );
      return rows[0]!;
    });
    return reply.status(201).send({ team: teamView(team) });
  });

  // R160: every team of the org, oldest first, for any member.
  app.get<{ Params: OrgParams }>("/orgs/:orgId/teams", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    await requireMember(pool, orgId, userId);
    const scope = `teams:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<TeamRow & { seq: number }>(
      `SELECT ${TEAM_COLUMNS}, t.seq FROM teams t
        WHERE t.org_id = $1 AND t.seq > $2 ORDER BY t.seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, scope, config.cursorSecret, teamView);
  });

  // R161, R163, R164 (D29: 404 → 403 → 400 → 404 parent → team_cycle → team_too_deep)
  app.patch<{ Params: TeamParams }>("/orgs/:orgId/teams/:teamId", async (req) => {
    const { userId } = caller(req);
    const { orgId, teamId } = req.params;
    const team = await withTx(pool, async (tx) => {
      const role = await lockAsMember(tx, orgId, userId);
      const current = await loadTeam(tx, orgId, teamId);
      if (role !== "owner") throw errors.forbidden("Only owners can change teams");
      const body = parseBody(patchTeamBody, req.body);
      let parentId = current.parent_team_id;
      if (body.parent_team_id !== undefined) {
        parentId = body.parent_team_id;
        if (parentId !== null) {
          const parent = await loadTeam(tx, orgId, parentId);
          if ((await subtreeIds(tx, current.id)).includes(parent.id)) {
            throw errors.badRequest(
              "team_cycle",
              "A team can't be moved under itself or a descendant",
            );
          }
          const parentLevel = (await ancestorIds(tx, parent.id)).length;
          if (parentLevel + (await subtreeHeight(tx, current.id)) > MAX_TEAM_DEPTH) throw tooDeep();
        }
      }
      const { rows } = await tx.query<TeamRow>(
        `UPDATE teams AS t SET name = $2, parent_team_id = $3 WHERE t.id = $1
         RETURNING ${TEAM_COLUMNS}`,
        [current.id, body.name ?? current.name, parentId],
      );
      return rows[0]!;
    });
    return { team: teamView(team) };
  });

  // R162: 409 team_not_empty is checked here under the org lock, not left to the FKs (D30).
  app.delete<{ Params: TeamParams }>("/orgs/:orgId/teams/:teamId", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId, teamId } = req.params;
    await withTx(pool, async (tx) => {
      const role = await lockAsMember(tx, orgId, userId);
      const team = await loadTeam(tx, orgId, teamId);
      if (role !== "owner") throw errors.forbidden("Only owners can delete teams");
      const { rows } = await tx.query<{ busy: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM teams WHERE parent_team_id = $1)
             OR EXISTS (SELECT 1 FROM events WHERE team_id = $1) AS busy`,
        [team.id],
      );
      if (rows[0]!.busy) {
        throw errors.conflict("team_not_empty", "Move or delete its child teams and events first");
      }
      // Memberships go with the team (ON DELETE CASCADE).
      await tx.query("DELETE FROM teams WHERE id = $1", [team.id]);
    });
    return reply.status(204).send();
  });

  // R166: any member, oldest membership first.
  app.get<{ Params: TeamParams }>("/orgs/:orgId/teams/:teamId/members", async (req) => {
    const { userId } = caller(req);
    const { orgId, teamId } = req.params;
    await requireMember(pool, orgId, userId);
    const team = await loadTeam(pool, orgId, teamId);
    const scope = `team-members:${team.id}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<TeamMemberRow & { seq: number }>(
      `SELECT u.id, u.email, u.name, u.created_at, tm.role, tm.seq
         FROM team_members tm JOIN users u ON u.id = tm.user_id
        WHERE tm.team_id = $1 AND tm.seq > $2 ORDER BY tm.seq LIMIT $3`,
      [team.id, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, scope, config.cursorSecret, teamMemberView);
  });

  // R167–R169 (D29: 404 team → 403 can't manage → 400 → 404 not an org member → 403 lead limits → 409)
  app.post<{ Params: TeamParams }>("/orgs/:orgId/teams/:teamId/members", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId, teamId } = req.params;
    const result = await withTx(pool, async (tx) => {
      const role = await lockAsMember(tx, orgId, userId);
      const team = await loadTeam(tx, orgId, teamId);
      const led = role === "owner" ? [] : await ledAncestors(tx, userId, team.id);
      if (role !== "owner" && led.length === 0) {
        throw errors.forbidden("Only owners and leads of this team or an ancestor manage it");
      }
      const body = parseBody(addTeamMemberBody, req.body);
      const { rows: users } = await tx.query<UserRow>(
        `SELECT u.id, u.email, u.name, u.created_at
           FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.org_id = $1 AND m.user_id = $2`,
        [orgId, body.user_id],
      );
      const user = users[0];
      if (!user) throw errors.notFound("Not a member of this organization"); // R167 rule 1
      if (role !== "owner") await assertLeadMayAdd(tx, orgId, led, user.id);
      const { rowCount } = await tx.query(
        `INSERT INTO team_members (team_id, org_id, user_id, role) VALUES ($1, $2, $3, $4)
         ON CONFLICT (team_id, user_id) DO NOTHING`,
        [team.id, orgId, user.id, body.role],
      );
      if (rowCount === 0) {
        throw errors.conflict("already_member", "That user is already in this team");
      }
      return { team_id: team.id, user: userView(user), role: body.role };
    });
    return reply.status(201).send(result);
  });

  // R168, R170 (D29: 404 team → 404 not in team → 403 can't manage → 403 last team)
  app.delete<{ Params: TeamMemberParams }>(
    "/orgs/:orgId/teams/:teamId/members/:userId",
    async (req, reply) => {
      const { userId } = caller(req);
      const { orgId, teamId, userId: targetId } = req.params;
      await withTx(pool, async (tx) => {
        const role = await lockAsMember(tx, orgId, userId);
        const team = await loadTeam(tx, orgId, teamId);
        const notInTeam = () => errors.notFound("Not a member of this team");
        if (!isUuid(targetId)) throw notInTeam();
        const { rowCount } = await tx.query(
          "SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2",
          [team.id, targetId],
        );
        if (rowCount === 0) throw notInTeam();
        if (role !== "owner") {
          if ((await ledAncestors(tx, userId, team.id)).length === 0) {
            throw errors.forbidden("Only owners and leads of this team or an ancestor manage it");
          }
          // R168: only an owner removes a user from their last team (leads themselves included).
          if ((await teamCount(tx, orgId, targetId)) <= 1) {
            throw errors.forbidden("Only an owner can remove a user from their last team");
          }
        }
        await tx.query("DELETE FROM team_members WHERE team_id = $1 AND user_id = $2", [
          team.id,
          targetId,
        ]);
      });
      return reply.status(204).send();
    },
  );
}

/**
 * R168 for a lead adding `targetId`: the user must already be in some team,
 * and in a team inside the subtree of one of the led teams that contain the
 * target team (`led`, from `ledAncestors`). Else 403.
 */
async function assertLeadMayAdd(
  tx: Tx,
  orgId: string,
  led: string[],
  targetId: string,
): Promise<void> {
  if ((await teamCount(tx, orgId, targetId)) === 0) {
    throw errors.forbidden("Only an owner can add a user to their first team");
  }
  for (const root of led) if (await inSubtree(tx, root, targetId)) return;
  throw errors.forbidden("A lead can only add users already in a team of their subtree");
}
