import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  paymentKinds,
  paymentViews,
  type PaymentDashboard,
  type PaymentReview,
  type PaymentCheck
} from "@ihatestubhub/core";
import { z } from "zod";
import type { AppDb } from "../db/client.js";
import type { DirectSalesService } from "./direct-sales.service.js";
import { directSales, hostedCheckouts, exchangePayments, paymentRechecks, pendingSettlements } from "../db/schema.js";
import type { CheckoutService } from "./checkout.service.js";
import type { ExchangeService } from "./exchange.service.js";

export const paymentQuery = z.object({
  view: z.enum(paymentViews).default("open"),
  q: z.string().trim().max(100).default(""),
  page: z.coerce.number().int().min(1).max(1000000).default(1)
});
export const paymentTarget = z.object({
  kind: z.enum(paymentKinds),
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
});

// The company-bound connection is the only source of data. Keep provider
// references, customer identities and checkout URLs out of the projection.
const records = sql`
  SELECT h.id, 'PRIMARY' AS kind, l.event_id, h.amount_cents, h.currency, h.created_at,
    CASE WHEN h.fulfillment_failed AND h.status = 'PENDING' THEN 'FULFILLMENT_FAILED' ELSE h.status END AS status,
    h.status = 'PENDING' AND h.session_id IS NOT NULL AS bound
  FROM hosted_checkouts h JOIN lottery_entries l ON h.entry_id = l.id
  UNION ALL
  SELECT id, 'PRIMARY', event_id, amount_cents, currency, created_at,
    CASE WHEN status = 'REFUNDED' THEN 'RELEASED' ELSE status END,
    (status = 'PENDING' AND session_id IS NOT NULL) OR (status IN ('REFUND_PENDING','REFUND_REVIEW') AND refund_id IS NOT NULL)
  FROM direct_sales WHERE amount_cents > 0
  UNION ALL
  SELECT x.id, x.kind, w.event_id, x.amount_cents, x.currency, x.created_at,
    CASE WHEN x.fulfillment_failed AND x.status = 'PENDING' THEN 'FULFILLMENT_FAILED' ELSE x.status END,
    x.status = 'PENDING' AND ((x.kind = 'MANUAL' AND x.session_id IS NOT NULL)
      OR (x.kind = 'AUTO' AND x.payment_intent_id IS NOT NULL))
  FROM exchange_payments x JOIN waitlist_entries w ON x.waitlist_id = w.id
  UNION ALL
  SELECT a.listing_id, CASE WHEN w.auto_buy_setup_intent_id IS NULL THEN 'MANUAL' ELSE 'AUTO' END,
    l.event_id, a.amount_cents, a.currency, a.created_at,
    CASE WHEN a.payment_intent_id IS NULL THEN 'PENDING' ELSE 'FULFILLMENT_FAILED' END, false
  FROM exchange_charge_attempts a
  JOIN exchange_listings l ON l.id = a.listing_id AND l.locked_by_waitlist_id = a.waitlist_id
  JOIN waitlist_entries w ON w.id = a.waitlist_id AND w.identity_id = a.identity_id
  WHERE l.status = 'SETTLING'
  UNION ALL
  SELECT s.id, 'REFUND', s.event_id, s.amount_cents, s.currency, s.created_at,
    CASE WHEN s.status <> 'HELD' THEN s.status
         WHEN s.attempted_at IS NULL AND s.release_at > now() THEN 'SCHEDULED'
         ELSE 'REFUND_PENDING' END,
    o.payment_provider = 'stripe' AND s.status IN ('HELD','REFUND_REVIEW') AND s.attempted_at IS NOT NULL
      AND nullif(s.settlement_ref_id, '') IS NOT NULL
  FROM pending_settlements s JOIN orders o ON o.id = s.buyer_order_id
  WHERE s.settlement_route = 'NATIVE_REFUND' AND (o.payment_provider = 'stripe' OR s.status = 'REFUND_REVIEW')
`;

const views = {
  open: sql`status IN ('PENDING','FULFILLMENT_FAILED','REFUND_PENDING','REFUND_REVIEW','FROZEN_DISPUTE')`,
  fulfillment: sql`status = 'FULFILLMENT_FAILED'`,
  refunds: sql`status IN ('REFUND_PENDING','REFUND_REVIEW','FROZEN_DISPUTE')`,
  all: sql`true`
};
const pageSize = 10;

export class PaymentReviewService {
  constructor(
    private readonly db: AppDb,
    private readonly checkout: CheckoutService | undefined,
    private readonly exchange: ExchangeService,
    private readonly direct: DirectSalesService
  ) {}

  async list(
    { view, q, page }: z.infer<typeof paymentQuery>,
    canRecheck: boolean
  ): Promise<PaymentDashboard> {
    // Compute counts and page in one snapshot. Only load histories for this page.
    const { rows } = await this.db.execute(sql`
      WITH matching AS (
        SELECT r.*, e.name AS event_name
        FROM (${records}) r JOIN events e ON e.id = r.event_id
        WHERE strpos(lower(e.name), lower(${q})) > 0 OR strpos(lower(r.id), lower(${q})) > 0
      ), totals AS (
        SELECT jsonb_build_object(
          'open', count(*) FILTER (WHERE ${views.open}),
          'fulfillment', count(*) FILTER (WHERE ${views.fulfillment}),
          'refunds', count(*) FILTER (WHERE ${views.refunds}),
          'all', count(*)
        ) AS counts, greatest(1, ceil((count(*) FILTER (WHERE ${views[view]}))::numeric / ${pageSize}))::int AS pages
        FROM matching
      ), selected AS (
        SELECT * FROM matching WHERE ${views[view]}
        ORDER BY created_at DESC, kind, id
        LIMIT ${pageSize} OFFSET (SELECT (least(${page}, pages) - 1) * ${pageSize} FROM totals)
      )
      SELECT counts, pages, least(${page}, pages) AS page, coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id', s.id, 'kind', s.kind, 'eventName', event_name, 'amountCents', amount_cents,
          'currency', currency, 'createdAt', s.created_at, 'status', s.status,
          'canRecheck', bound AND ${canRecheck && Boolean(this.checkout)},
          'checks', (SELECT coalesce(jsonb_agg(checks), '[]') FROM (
            SELECT operator_id AS "operatorId", created_at AS "createdAt", before_status AS "before",
                   after_status AS "after", outcome
            FROM payment_rechecks WHERE kind = s.kind AND reference = s.id
            ORDER BY created_at DESC, id LIMIT 5
          ) checks)
        ) ORDER BY s.created_at DESC, s.kind, s.id)
        FROM selected s
      ), '[]') AS items FROM totals
    `);
    return rows[0] as unknown as PaymentDashboard;
  }

  private async lookup({ kind, id }: z.infer<typeof paymentTarget>) {
    const { rows } = await this.db.execute(sql`
      SELECT status, bound FROM (${records}) r WHERE kind = ${kind} AND id = ${id}
    `);
    return rows[0] as { status: PaymentReview["status"]; bound: boolean } | undefined;
  }

  async recheck(target: z.infer<typeof paymentTarget>, operatorId: string) {
    const { kind, id } = target;
    const current = await this.lookup(target);
    if (!current) return { code: 404, error: "Payment not found." } as const;
    if (!current.bound || !this.checkout)
      return { code: 409, error: "Payment cannot be rechecked." } as const;

    // Save intent before network I/O. An interrupted check remains visible after restart.
    const checkId = randomUUID();
    await this.db.insert(paymentRechecks).values({
      id: checkId,
      kind,
      reference: id,
      operatorId,
      beforeStatus: current.status
    });
    let outcome: PaymentCheck["outcome"] = "CHECKED";
    try {
      if (kind === "REFUND") {
        const [item] = await this.db.select().from(pendingSettlements).where(eq(pendingSettlements.id, id));
        if (!item?.settlementRefId) throw new Error("Refund unavailable.");
        await this.exchange.reconcileRefund(id, item.settlementRefId);
      } else if (kind === "PRIMARY") {
        const [item] = await this.db.select().from(hostedCheckouts).where(eq(hostedCheckouts.id, id));
        if (item?.sessionId) await this.checkout.status(id, item.identityId, true);
        else {
          const [sale] = await this.db.select().from(directSales).where(eq(directSales.id, id));
          if (!sale) throw new Error("Checkout unavailable.");
          await this.direct.recheck(sale);
        }
      } else {
        const [item] = await this.db
          .select()
          .from(exchangePayments)
          .where(and(eq(exchangePayments.id, id), eq(exchangePayments.kind, kind)));
        if (!item || !this.exchange.checkout) throw new Error("Exchange unavailable.");
        await this.exchange.checkout.recheck(item);
      }
    } catch {
      // Never expose provider errors or checkout details to an operator.
      outcome = "ERROR";
    }
    const after = (await this.lookup(target))?.status ?? null;
    await this.db
      .update(paymentRechecks)
      .set({ outcome, afterStatus: after })
      .where(eq(paymentRechecks.id, checkId));
    return { outcome, after };
  }
}
