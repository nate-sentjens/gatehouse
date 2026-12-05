import type { FastifyInstance } from "fastify";
import type { Queryable } from "../db/pool.js";
import { caller } from "../http/auth.js";
import { errors } from "../http/errors.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { parseBody } from "../http/validation.js";
import { type EventScope, eventScope, isLead } from "../lib/access.js";
import { isUuid, lockOrgRow } from "../lib/orgs.js";
import { withTx } from "../db/pool.js";
import { blockedAtRegistration, parseWebhookUrl } from "../lib/ssrf.js";
import { isoMillis } from "../lib/time.js";
import { generateWebhookSecret } from "../lib/tokens.js";
import { createWebhookBody } from "../schemas/index.js";

interface WebhookRow {
  id: string;
  url: string;
  events: string[];
  created_at: Date;
  seq: number;
}

/** `webhook` shape (SPEC §2.6). The secret is only in the create response. */
const webhookView = (r: WebhookRow) => ({
  id: r.id,
  url: r.url,
  events: r.events,
  created_at: isoMillis(r.created_at),
});

interface AttemptRow {
  id: string;
  webhook_id: string;
  event_id: string;
  type: string;
  attempt: number;
  status_code: number | null;
  created_at: Date;
  seq: number;
}

/** `delivery` shape (SPEC §2.6): one item per HTTP attempt (R143). */
const attemptView = (r: AttemptRow) => ({
  id: r.id,
  webhook_id: r.webhook_id,
  event_id: r.event_id,
  type: r.type,
  attempt: r.attempt,
  status_code: r.status_code,
  created_at: isoMillis(r.created_at),
});

/**
 * R140–R143, R185, D28: 404 for non-members; then owners, or staff who lead
 * at least one team now; anyone else 403.
 */
async function manager(db: Queryable, orgId: string, userId: string): Promise<EventScope> {
  const scope = await eventScope(db, orgId, userId);
  if (scope.role !== "owner" && !isLead(scope)) {
    throw errors.forbidden("Only owners and team leads can manage webhooks");
  }
  return scope;
}

/** A webhook the caller may manage: any of the org's for owners, their own for leads; else 404. */
async function ownWebhook(
  db: Queryable,
  scope: EventScope,
  orgId: string,
  userId: string,
  webhookId: string,
): Promise<string> {
  if (!isUuid(webhookId)) throw errors.notFound();
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM webhooks
      WHERE id = $1 AND org_id = $2 AND ($3::boolean OR (created_by = $4 AND scope = 'lead'))`,
    [webhookId, orgId, scope.role === "owner", userId],
  );
  if (!rows[0]) throw errors.notFound();
  return rows[0].id;
}

/** Bounds fan-out per triggering action and worker load per tenant. */
export const MAX_WEBHOOKS_PER_ORG = 1000;

/** F11: R140–R153; delta-1 lead webhooks R185, R186 (D28). */
export async function webhookRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  // R140, R151–R153, R185: scope fixed at creation ('org' for owners, else 'lead').
  app.post<{ Params: { orgId: string } }>("/orgs/:orgId/webhooks", async (req, reply) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const scope = await manager(pool, orgId, userId);
    const body = parseBody(createWebhookBody, req.body);
    const target = parseWebhookUrl(body.url, config.webhookAllowedHosts);
    if (!target) {
      throw errors.validation("url must be an http or https URL", [
        { path: "url", message: "must be an http or https URL" },
      ]);
    }
    if (await blockedAtRegistration(target)) {
      throw errors.validation("url must not point to a private or internal address", [
        { path: "url", message: "blocked address" },
      ]);
    }
    const secret = generateWebhookSecret();
    const row = await withTx(pool, async (tx) => {
      // Limit (SPEC §4 "Webhooks per org"): counted under the org row lock.
      await lockOrgRow(tx, orgId, "update");
      const { rows: n } = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM webhooks WHERE org_id = $1",
        [orgId],
      );
      if (n[0]!.n >= MAX_WEBHOOKS_PER_ORG) {
        throw errors.validation(`An org can have at most ${MAX_WEBHOOKS_PER_ORG} webhooks`, [
          { path: "url", message: "webhook limit reached" },
        ]);
      }
      const { rows } = await tx.query<WebhookRow>(
        `INSERT INTO webhooks (org_id, url, events, secret, created_by, scope)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, url, events, created_at, seq`,
        [orgId, body.url, body.events, secret, userId, scope.role === "owner" ? "org" : "lead"],
      );
      return rows[0]!;
    });
    return reply.status(201).send({ webhook: webhookView(row), secret });
  });

  // R141, R185: owners list every webhook of the org; a lead only their own.
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/webhooks", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    const access = await manager(pool, orgId, userId);
    const scope = `webhooks:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<WebhookRow>(
      `SELECT id, url, events, created_at, seq FROM webhooks
        WHERE org_id = $1 AND ($2::boolean OR (created_by = $3 AND scope = 'lead')) AND seq > $4
        ORDER BY seq LIMIT $5`,
      [orgId, access.role === "owner", userId, page.afterSeq, page.limit + 1],
    );
    return toPage(rows, page, scope, config.cursorSecret, webhookView);
  });

  // R142, R185: pending deliveries go with it (cascade).
  app.delete<{ Params: { orgId: string; webhookId: string } }>(
    "/orgs/:orgId/webhooks/:webhookId",
    async (req, reply) => {
      const { userId } = caller(req);
      const { orgId, webhookId } = req.params;
      const access = await manager(pool, orgId, userId);
      const id = await ownWebhook(pool, access, orgId, userId, webhookId);
      await pool.query("DELETE FROM webhooks WHERE id = $1", [id]);
      return reply.status(204).send();
    },
  );

  // R143: every HTTP attempt, oldest first.
  app.get<{ Params: { orgId: string; webhookId: string } }>(
    "/orgs/:orgId/webhooks/:webhookId/deliveries",
    async (req) => {
      const { userId } = caller(req);
      const { orgId, webhookId } = req.params;
      const access = await manager(pool, orgId, userId);
      const id = await ownWebhook(pool, access, orgId, userId, webhookId);
      const scope = `deliveries:${id}`;
      const page = parsePageParams(
        req.query as Record<string, unknown>,
        scope,
        config.cursorSecret,
      );
      const { rows } = await pool.query<AttemptRow>(
        `SELECT a.id, a.webhook_id, d.event_id, e.type, a.attempt, a.status_code, a.created_at, a.seq
           FROM webhook_attempts a
           JOIN webhook_deliveries d ON d.id = a.delivery_id
           JOIN webhook_events e ON e.id = d.event_id
          WHERE a.webhook_id = $1 AND a.seq > $2
          ORDER BY a.seq LIMIT $3`,
        [id, page.afterSeq, page.limit + 1],
      );
      return toPage(rows, page, scope, config.cursorSecret, attemptView);
    },
  );
}
