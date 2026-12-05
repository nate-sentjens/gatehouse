import type { FastifyInstance } from "fastify";
import { pgConstraint, pgErrorCode, type Queryable, type Tx, withTx } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import {
  isUuid,
  memberRole,
  type OrgRow,
  orgView,
  requireMember,
  type Role,
  wouldRemoveLastOwner,
} from "../lib/orgs.js";
import { type UserRow, userView } from "../lib/users.js";
import { addMemberBody, createOrgBody, patchMemberBody } from "../schemas/index.js";

const ORG_COLUMNS = "o.id, o.name, o.slug, o.created_at";
const MEMBER_COLUMNS = "u.id, u.email, u.name, u.created_at, m.role";

type MemberRow = UserRow & { role: Role };

const memberView = (row: MemberRow) => ({
  user: userView(row),
  role: row.role,
});

interface OrgParams {
  orgId: string;
}
interface MemberParams extends OrgParams {
  userId: string;
}

/** F3: R17–R27, R39–R47 */
export async function orgRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  // R17, R39, R40
  app.post("/orgs", async (req, reply) => {
    const { userId } = caller(req);
    const body = parseBody(createOrgBody, req.body);
    try {
      const org = await withTx(pool, async (tx) => {
        const { rows } = await tx.query<OrgRow>(
          `INSERT INTO orgs AS o (name, slug) VALUES ($1, $2) RETURNING ${ORG_COLUMNS}`,
          [body.name, body.slug],
        );
        const created = rows[0]!;
        await tx.query("INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'owner')", [
          created.id,
          userId,
        ]);
        return created;
      });
      return reply.status(201).send({ org: orgView(org) });
    } catch (err) {
      // R40: the unique constraint decides concurrent creates with one slug.
      if (pgErrorCode(err) === "23505" && pgConstraint(err) === "orgs_slug_key") {
        throw errors.conflict("slug_taken", "An organization with this slug already exists");
      }
      throw err;
    }
  });

  // R41: the caller's orgs, oldest first, each with the caller's role.
  app.get("/orgs", async (req) => {
    const { userId } = caller(req);
    const scope = `orgs:${userId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<OrgRow & { role: Role; seq: number }>(
      `SELECT ${ORG_COLUMNS}, o.seq, m.role
         FROM memberships m JOIN orgs o ON o.id = m.org_id
        WHERE m.user_id = $1 AND o.seq > $2
        ORDER BY o.seq
        LIMIT $3`,
      [userId, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, scope, config.cursorSecret, (r) => ({ ...orgView(r), role: r.role }));
  });

  // R42
  app.get<{ Params: OrgParams }>("/orgs/:orgId", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    await requireMember(pool, orgId, userId);
    const { rows } = await pool.query<OrgRow>(`SELECT ${ORG_COLUMNS} FROM orgs o WHERE o.id = $1`, [
      orgId,
    ]);
    const org = rows[0];
    if (!org) throw errors.notFound();
    return { org: orgView(org) };
  });

  // R43: members, oldest membership first.
  app.get<{ Params: OrgParams }>("/orgs/:orgId/members", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    await requireMember(pool, orgId, userId);
    const scope = `members:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<MemberRow & { seq: number }>(
      `SELECT ${MEMBER_COLUMNS}, m.seq
         FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 AND m.seq > $2
        ORDER BY m.seq
        LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, scope, config.cursorSecret, memberView);
  });

  // R23, R44: owner adds an existing user by email.
  app.post<{ Params: OrgParams }>("/orgs/:orgId/members", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const result = await withTx(pool, async (tx) => {
      await lockOrgAsOwner(tx, orgId, userId);
      const body = parseBody(addMemberBody, req.body);
      const { rows: users } = await tx.query<UserRow>(
        "SELECT id, email, name, created_at FROM users WHERE lower(email) = lower($1)",
        [body.email],
      );
      const user = users[0];
      if (!user) throw errors.notFound("No user with that email");
      // The org row lock serialises adds; the primary key is the backstop.
      const { rowCount } = await tx.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (org_id, user_id) DO NOTHING`,
        [orgId, user.id, body.role],
      );
      if (rowCount === 0) {
        throw errors.conflict(
          "already_member",
          "That user is already a member of this organization",
        );
      }
      return { user: userView(user), role: body.role };
    });
    return reply.status(201).send(result);
  });

  // R23, R45, R47: change a member's role.
  app.patch<{ Params: MemberParams }>("/orgs/:orgId/members/:userId", async (req) => {
    const { userId } = caller(req);
    const { orgId, userId: targetId } = req.params;
    await requireOwnerBeforeLock(orgId, userId, targetId);
    return withTx(pool, async (tx) => {
      await lockOrg(tx, orgId);
      const target = await loadMember(tx, orgId, targetId);
      const body = parseBody(patchMemberBody, req.body);
      if (wouldRemoveLastOwner(target.role, body.role, await countOwners(tx, orgId))) {
        throw lastOwner();
      }
      await requireStillOwner(tx, orgId, userId);
      if (target.role === body.role) return memberView(target);
      await tx.query("UPDATE memberships SET role = $3 WHERE org_id = $1 AND user_id = $2", [
        orgId,
        targetId,
        body.role,
      ]);
      return memberView({ ...target, role: body.role });
    });
  });

  // R23, R46, R47: remove a member.
  app.delete<{ Params: MemberParams }>("/orgs/:orgId/members/:userId", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId, userId: targetId } = req.params;
    await requireOwnerBeforeLock(orgId, userId, targetId);
    await withTx(pool, async (tx) => {
      await lockOrg(tx, orgId);
      const target = await loadMember(tx, orgId, targetId);
      if (wouldRemoveLastOwner(target.role, null, await countOwners(tx, orgId))) {
        throw lastOwner();
      }
      await requireStillOwner(tx, orgId, userId);
      await tx.query("DELETE FROM memberships WHERE org_id = $1 AND user_id = $2", [
        orgId,
        targetId,
      ]);
    });
    return reply.status(204).send();
  });

  /**
   * R45–R47 step 1 (D18): the caller's role, read before the org lock. 404 for
   * non-members. For a non-owner, R13 puts 404 before 403, so a target that
   * isn't a member is 404 and only then is the caller refused with 403.
   * Reading the role before waiting on the lock means an owner who loses a
   * demote-each-other race still reaches the last-owner rule and gets 409
   * `last_owner`, as R47 requires.
   */
  async function requireOwnerBeforeLock(
    orgId: string,
    userId: string,
    targetId: string,
  ): Promise<void> {
    if ((await requireMember(pool, orgId, userId)) === "owner") return;
    await loadMember(pool, orgId, targetId);
    throw errors.forbidden();
  }
}

/**
 * R44–R47: lock the org row. Every membership change in an org takes this
 * lock, so the owner count can't change underneath the transaction.
 */
async function lockOrg(tx: Tx, orgId: string): Promise<void> {
  if (!isUuid(orgId)) throw errors.notFound();
  const { rows } = await tx.query("SELECT 1 FROM orgs WHERE id = $1 FOR UPDATE", [orgId]);
  if (rows.length === 0) throw errors.notFound();
}

/** R44: add member — lock, then the caller must be an owner (404, then 403). */
async function lockOrgAsOwner(tx: Tx, orgId: string, userId: string): Promise<void> {
  await lockOrg(tx, orgId);
  if ((await requireMember(tx, orgId, userId)) !== "owner") throw errors.forbidden();
}

/**
 * R45–R47 step 4 (D18): under the lock, after the last-owner rule. The caller
 * may have been demoted or removed while waiting for the lock; if so, and the
 * change wasn't already refused as `last_owner`, it is 403.
 */
async function requireStillOwner(tx: Tx, orgId: string, userId: string): Promise<void> {
  if ((await memberRole(tx, orgId, userId)) !== "owner") throw errors.forbidden();
}

/** R45, R46: the target must be a member of this org, else 404. */
async function loadMember(tx: Queryable, orgId: string, targetId: string): Promise<MemberRow> {
  if (!isUuid(targetId)) throw errors.notFound("Not a member of this organization");
  const { rows } = await tx.query<MemberRow>(
    `SELECT ${MEMBER_COLUMNS}
       FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 AND m.user_id = $2`,
    [orgId, targetId],
  );
  const member = rows[0];
  if (!member) throw errors.notFound("Not a member of this organization");
  return member;
}

async function countOwners(tx: Tx, orgId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'owner'",
    [orgId],
  );
  return rows[0]!.n;
}

const lastOwner = () =>
  errors.conflict("last_owner", "An organization must always have at least one owner");
