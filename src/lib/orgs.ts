import type { Queryable } from "../db/pool.js";
import { errors } from "../http/errors.js";
import { UUID_RE } from "../schemas/common.js";
import { isoMillis } from "./time.js";

/** R17: a member has exactly one of these roles; non-members are attendees. */
export type Role = "owner" | "staff";

/** IDs are UUIDs (D4). Anything else can't name a resource, so it is a 404. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export interface OrgRow {
  id: string;
  name: string;
  slug: string;
  created_at: Date;
}

export interface OrgView {
  id: string;
  name: string;
  slug: string;
  created_at: string;
}

/** `org` shape (SPEC §2.6). */
export function orgView(row: OrgRow): OrgView {
  return { id: row.id, name: row.name, slug: row.slug, created_at: isoMillis(row.created_at) };
}

/** The caller's role in `orgId`, or null when they aren't a member (or the id is malformed). */
export async function memberRole(
  db: Queryable,
  orgId: string,
  userId: string,
): Promise<Role | null> {
  if (!isUuid(orgId)) return null;
  const { rows } = await db.query<{ role: Role }>(
    "SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2",
    [orgId, userId],
  );
  return rows[0]?.role ?? null;
}

/**
 * R18, R27, R12: resolve the caller's role in an org. Non-members, unknown
 * orgs and malformed ids are all 404, so an org's existence never leaks.
 */
export async function requireMember(db: Queryable, orgId: string, userId: string): Promise<Role> {
  const role = await memberRole(db, orgId, userId);
  if (role === null) throw errors.notFound();
  return role;
}

/**
 * R20, R22, R23, R27: owner-only actions. Non-members get 404 first, then
 * staff get 403 `forbidden` (R13: 404 before 403).
 */
export async function requireOwner(db: Queryable, orgId: string, userId: string): Promise<void> {
  const role = await requireMember(db, orgId, userId);
  if (role !== "owner") throw errors.forbidden();
}

/**
 * R47: true when changing a member from `current` to `next` (null = removed)
 * would leave the org with no owner. `ownerCount` includes the member.
 */
export function wouldRemoveLastOwner(
  current: Role,
  next: Role | null,
  ownerCount: number,
): boolean {
  return current === "owner" && next !== "owner" && ownerCount <= 1;
}

/**
 * Lock the org row (R44–R47, delta-1 D30). Member and team changes take it
 * `FOR UPDATE`; event writes that set a team take it `FOR SHARE`. A missing
 * or malformed org is 404.
 */
export async function lockOrgRow(
  db: Queryable,
  orgId: string,
  mode: "update" | "share" = "update",
): Promise<void> {
  if (!isUuid(orgId)) throw errors.notFound();
  const lock = mode === "update" ? "FOR UPDATE" : "FOR SHARE";
  const { rows } = await db.query(`SELECT 1 FROM orgs WHERE id = $1 ${lock}`, [orgId]);
  if (rows.length === 0) throw errors.notFound();
}
