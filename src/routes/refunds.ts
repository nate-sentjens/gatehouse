import type { FastifyInstance } from "fastify";
import { caller } from "../http/auth.js";
import { parsePageParams, toPage } from "../http/pagination.js";
import { requireOwner } from "../lib/orgs.js";
import { isoMillis } from "../lib/time.js";
import { stub } from "./stub.js";

interface LedgerRow {
  id: string;
  org_id: string;
  order_id: string;
  type: "payment" | "refund";
  amount_cents: number;
  created_at: Date;
  seq: number;
}

/** `ledger_entry` shape (SPEC §2.6). */
const ledgerView = (r: LedgerRow) => ({
  id: r.id,
  org_id: r.org_id,
  order_id: r.order_id,
  type: r.type,
  amount_cents: r.amount_cents,
  created_at: isoMillis(r.created_at),
});

/** F8: R104–R115 */
export async function refundRoutes(app: FastifyInstance): Promise<void> {
  const { pool, config } = app.ctx;

  stub(app, "POST", "/orgs/:orgId/orders/:orderId/refunds", "required");

  // R112–R114: owner only; summary always covers the whole org.
  app.get<{ Params: { orgId: string } }>("/orgs/:orgId/ledger", async (req) => {
    const { userId } = caller(req);
    const { orgId } = req.params;
    await requireOwner(pool, orgId, userId);
    const scope = `ledger:${orgId}`;
    const page = parsePageParams(req.query as Record<string, unknown>, scope, config.cursorSecret);
    const { rows } = await pool.query<LedgerRow>(
      `SELECT id, org_id, order_id, type, amount_cents, created_at, seq FROM ledger_entries
        WHERE org_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [orgId, page.afterSeq, page.limit + 1],
    );
    const { rows: sums } = await pool.query<{ gross: number; refunded: number }>(
      `SELECT COALESCE(sum(amount_cents) FILTER (WHERE type = 'payment'), 0)::bigint AS gross,
              COALESCE(sum(amount_cents) FILTER (WHERE type = 'refund'), 0)::bigint AS refunded
         FROM ledger_entries WHERE org_id = $1`,
      [orgId],
    );
    const { gross, refunded } = sums[0]!;
    return {
      ...toPage(rows, page, scope, config.cursorSecret, ledgerView),
      summary: { gross_cents: gross, refunded_cents: refunded, net_cents: gross - refunded },
    };
  });
}
