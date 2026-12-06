// Loyalty & Coupons (Phase 10, module M15) — the module NOSH never
// had. Points live in ONE append-only ledger per customer; coupons are
// validated through the same discount-outcome path as discount rules
// (see prepareOrder in lib/till.ts). Nothing here is a side channel:
// a redemption IS a billing-engine discount, an earn IS a ledger row
// written inside the payment transaction.
//
// EARN RULE (exact, and asserted by the Phase 10 suite):
//   points = floor(order.grand_total_paisa / 10000) × earn_points_per_100rs
// i.e. one rate unit per FULL Rs 100 of the paid total. Earned at BOTH
// payment chokepoints (till pay route + offline sync apply), once per
// order, only when the tenant enabled loyalty and the order carries a
// customer.
//
// REDEEM: points are converted at point_value_paisa and applied as an
// engine fixed discount named "Loyalty points" when the order is RUNG
// (lib/till.ts prepareOrder). The redeem ledger row is written in the
// same transaction as the order (persistNewOrder), so a discount on a
// saved order always has its points already moved.
//
// REVERSALS (void / refund, from the void route):
//   * redeemed points return in full ('adjust' +points);
//   * on a REFUND, the order's earn is clawed back ('adjust' −points)
//     CLAMPED at the customer's live balance: points already spent are
//     not clawed, and the clawback row's note states the earned figure
//     and the amount actually clawed. The ledger's balance therefore
//     NEVER goes negative — enforced three ways: the writer takes the
//     customer row lock and recomputes the chain, the insert carries
//     balance_after, and the table CHECKs balance_after >= 0.

import type { PoolClient } from "pg";
import type { SessionClaims } from "@/lib/api";
import { featureEnabledWithClient } from "@/lib/features";

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export interface LoyaltySettings {
  enabled: boolean;
  earn_points_per_100rs: number;
  point_value_paisa: number;
  min_redeem_points: number;
}

export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = {
  enabled: false,
  earn_points_per_100rs: 1,
  point_value_paisa: 100,
  min_redeem_points: 1,
};

export async function getLoyaltySettings(
  client: PoolClient,
): Promise<LoyaltySettings> {
  const res = await client.query<LoyaltySettings>(
    `SELECT enabled, earn_points_per_100rs, point_value_paisa, min_redeem_points
       FROM loyalty_settings`,
  );
  return res.rows[0] ?? DEFAULT_LOYALTY_SETTINGS;
}

// ---------------------------------------------------------------------------
// The ledger
// ---------------------------------------------------------------------------

/** The customer's live balance: the sum of the signed chain (the chain
 *  starts at 0, so the sum IS the latest balance_after). */
export async function loyaltyBalance(
  client: PoolClient,
  customerId: string,
): Promise<number> {
  const res = await client.query<{ bal: number }>(
    `SELECT COALESCE(sum(points), 0)::int AS bal
       FROM loyalty_ledger WHERE customer_id = $1`,
    [customerId],
  );
  return int(res.rows[0]?.bal);
}

/**
 * Append one entry to a customer's chain. Takes the customer row lock
 * (FOR UPDATE) so concurrent writers for the same customer serialize;
 * balance_after is recomputed inside that lock. A movement that would
 * take the balance negative throws — callers pre-validate and refuse
 * loudly, so reaching the throw means a bug, and the transaction must
 * roll back rather than write a corrupt chain.
 */
export async function appendLoyaltyEntry(
  client: PoolClient,
  args: {
    tenantId: string;
    customerId: string;
    orderId?: string | null;
    kind: "earn" | "redeem" | "adjust";
    points: number; // signed, non-zero
    note?: string | null;
    relatedEntryId?: string | null;
    createdBy?: string | null;
  },
): Promise<{ id: string; balanceAfter: number }> {
  if (!Number.isInteger(args.points) || args.points === 0) {
    throw new Error("loyalty entry points must be a non-zero integer");
  }
  const lock = await client.query(
    "SELECT id FROM customers WHERE id = $1 FOR UPDATE",
    [args.customerId],
  );
  if (lock.rowCount === 0) throw new Error("loyalty entry for unknown customer");
  const balance = await loyaltyBalance(client, args.customerId);
  const balanceAfter = balance + args.points;
  if (balanceAfter < 0) {
    throw new Error(
      `loyalty balance would go negative for customer ${args.customerId}: ${balance} + ${args.points}`,
    );
  }
  const res = await client.query<{ id: string }>(
    `INSERT INTO loyalty_ledger
       (tenant_id, customer_id, order_id, kind, points, balance_after,
        note, related_entry_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id`,
    [
      args.tenantId,
      args.customerId,
      args.orderId ?? null,
      args.kind,
      args.points,
      balanceAfter,
      args.note ?? null,
      args.relatedEntryId ?? null,
      args.createdBy ?? null,
    ],
  );
  return { id: res.rows[0].id, balanceAfter };
}

// ---------------------------------------------------------------------------
// Resume-edit reconcile (Audit #20): a saved loyalty order was edited
// and the promotion re-derived to FEWER points than the order holds
// (the bill shrank, or the per-bill cap bit). The held amount must
// shrink to the new figure without ever double-refunding. A bare
// adjust cannot do this safely: if it points at the redeem row the
// redeem reads as reversed and a later void refunds 0 for the points
// still held; if it points at nothing, a later void refunds the
// ORIGINAL amount on top of the partial refund and the customer
// gains points. So the current redeem is reversed in full (each
// unreversed redeem row gets its own refund, related to that row)
// and a FRESH redeem row is written for the new amount — the ledger
// nets to the new held amount and a later void refunds exactly it.
// newPoints === 0 is not a shrink, it is a drop — the caller uses
// reverseLoyaltyForOrder(refund:false) for that. newPoints >= the
// held amount is a no-op (re-derivation never grows the hold: the
// request is the stored figure).
// ---------------------------------------------------------------------------
export async function reconcileLoyaltyPointsForEdit(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  orderNumber: number,
  newPoints: number,
): Promise<void> {
  const heldRes = await client.query<{ id: string; points: number }>(
    `SELECT id, points FROM loyalty_ledger
      WHERE order_id = $1 AND kind = 'redeem'
      ORDER BY created_at`,
    [orderId],
  );
  // A redeem already reversed by an earlier edit (an adjust pointing
  // at it via related_entry_id) no longer counts as held — the same
  // idempotency rule reverseLoyaltyForOrder uses.
  const reversedRes = await client.query<{ related_entry_id: string }>(
    `SELECT related_entry_id FROM loyalty_ledger
      WHERE order_id = $1 AND kind = 'adjust' AND related_entry_id IS NOT NULL`,
    [orderId],
  );
  const reversedIds = new Set(reversedRes.rows.map((r) => r.related_entry_id));
  const heldRows = heldRes.rows.filter((row) => !reversedIds.has(row.id));
  const held = heldRows.reduce((sum, row) => sum + Math.abs(row.points), 0);
  if (held <= newPoints || newPoints <= 0) return;
  const orderRes = await client.query<{ customer_id: string | null }>(
    "SELECT customer_id FROM orders WHERE id = $1",
    [orderId],
  );
  const customerId = orderRes.rows[0]?.customer_id ?? null;
  if (!customerId) return;
  for (const row of heldRows) {
    await appendLoyaltyEntry(client, {
      tenantId: session.tenantId,
      customerId,
      orderId,
      kind: "adjust",
      points: Math.abs(row.points),
      note: `Points returned — order #${orderNumber} edited`,
      relatedEntryId: row.id,
      createdBy: session.userId,
    });
  }
  await appendLoyaltyEntry(client, {
    tenantId: session.tenantId,
    customerId,
    orderId,
    kind: "redeem",
    points: -newPoints,
    note: `Redeemed on order #${orderNumber} (edited)`,
    createdBy: session.userId,
  });
}

// ---------------------------------------------------------------------------
// Earn — called from BOTH payment chokepoints, inside the payment
// transaction, after the order flips to 'paid'. Idempotent per order:
// a second call (a retried sync, a re-run hook) finds the earn row and
// does nothing.
// ---------------------------------------------------------------------------
export async function earnLoyaltyForPaidOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
): Promise<{ points: number } | null> {
  const orderRes = await client.query<{
    customer_id: string | null;
    grand_total_paisa: number;
    order_number: number;
  }>(
    "SELECT customer_id, grand_total_paisa, order_number FROM orders WHERE id = $1",
    [orderId],
  );
  const order = orderRes.rows[0];
  if (!order || !order.customer_id) return null;
  const settings = await getLoyaltySettings(client);
  if (!settings.enabled || settings.earn_points_per_100rs <= 0) return null;
  // Platform feature control (013): with the Loyalty feature switched
  // off for the tenant, no points are earned at either payment
  // chokepoint — the module is off, exactly as if its own switch were.
  if (!(await featureEnabledWithClient(client, session.tenantId, "loyalty"))) {
    return null;
  }
  const existing = await client.query(
    "SELECT id FROM loyalty_ledger WHERE order_id = $1 AND kind = 'earn'",
    [orderId],
  );
  if ((existing.rowCount ?? 0) > 0) return null;
  const points =
    Math.floor(int(order.grand_total_paisa) / 10000) *
    settings.earn_points_per_100rs;
  if (points <= 0) return null;
  await appendLoyaltyEntry(client, {
    tenantId: session.tenantId,
    customerId: order.customer_id,
    orderId,
    kind: "earn",
    points,
    note: `Earned on order #${order.order_number}`,
    createdBy: session.userId,
  });
  return { points };
}

// ---------------------------------------------------------------------------
// Reversal — called from the void route in the void/refund transaction.
//   * the order's redeemed points return in full;
//   * refunds also claw the earn back, clamped at the live balance
//     (returned redemptions land first, so they count toward what can
//     be clawed — the note records earned vs clawed exactly).
// Idempotent: each reversal points at its source row via
// related_entry_id, and an already-reversed source is skipped.
// ---------------------------------------------------------------------------
export async function reverseLoyaltyForOrder(
  client: PoolClient,
  session: SessionClaims,
  orderId: string,
  opts: {
    refund: boolean;
    /**
     * Refund to THIS customer instead of the order's current one.
     * The resume-edit PUT passes the order's STORED customer: its
     * UPDATE rewrites orders.customer_id before the paper trail
     * runs, so reading the row here would refund a customer-changed
     * order's points to the NEW customer (Audit #20 drive catch —
     * order #462's 500 points landed on the new customer, not the
     * one who redeemed them). Void/refund leave the customer
     * untouched and omit this.
     */
    customerId?: string | null;
  },
): Promise<void> {
  const orderRes = await client.query<{
    customer_id: string | null;
    order_number: number;
  }>("SELECT customer_id, order_number FROM orders WHERE id = $1", [orderId]);
  const order = orderRes.rows[0];
  if (!order || !order.customer_id) return;
  const customerId = opts.customerId ?? order.customer_id;

  const sources = await client.query<{
    id: string;
    kind: string;
    points: number;
  }>(
    `SELECT id, kind, points FROM loyalty_ledger
      WHERE order_id = $1 AND kind IN ('earn', 'redeem')
      ORDER BY created_at`,
    [orderId],
  );
  const already = await client.query<{ related_entry_id: string }>(
    `SELECT related_entry_id FROM loyalty_ledger
      WHERE order_id = $1 AND kind = 'adjust' AND related_entry_id IS NOT NULL`,
    [orderId],
  );
  const reversedIds = new Set(already.rows.map((r) => r.related_entry_id));

  // 1. Redeemed points return in full, void or refund alike.
  for (const row of sources.rows) {
    if (row.kind !== "redeem" || reversedIds.has(row.id)) continue;
    await appendLoyaltyEntry(client, {
      tenantId: session.tenantId,
      customerId,
      orderId,
      kind: "adjust",
      points: -int(row.points),
      note: `Points returned — order #${order.order_number} ${opts.refund ? "refunded" : "voided"}`,
      relatedEntryId: row.id,
      createdBy: session.userId,
    });
  }

  // 2. Refunds claw the earn back, clamped at the live balance.
  if (opts.refund) {
    for (const row of sources.rows) {
      if (row.kind !== "earn" || reversedIds.has(row.id)) continue;
      const earned = int(row.points);
      const balance = await loyaltyBalance(client, customerId);
      const claw = Math.min(earned, balance);
      if (claw > 0) {
        await appendLoyaltyEntry(client, {
          tenantId: session.tenantId,
          customerId,
          orderId,
          kind: "adjust",
          points: -claw,
          note:
            claw === earned
              ? `Earn reversed — order #${order.order_number} refunded`
              : `Earn reversed on refund of order #${order.order_number}: earned ${earned} points, ${claw} clawed back (the rest were already spent)`,
          relatedEntryId: row.id,
          createdBy: session.userId,
        });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Coupon reversal — void/refund frees the redemption (usage limits
// count only rows with reversed_at IS NULL).
// ---------------------------------------------------------------------------
export async function reverseCouponForOrder(
  client: PoolClient,
  orderId: string,
): Promise<void> {
  await client.query(
    `UPDATE coupon_redemptions SET reversed_at = now()
      WHERE order_id = $1 AND reversed_at IS NULL`,
    [orderId],
  );
}

/** Loyalty liability: the paisa value of every unspent point in the
 *  tenant — money the house owes its customers in discounts. */
export async function loyaltyLiability(
  client: PoolClient,
): Promise<{
  outstanding_points: number;
  value_paisa: number;
  customers_with_points: number;
  enabled: boolean;
  point_value_paisa: number;
}> {
  const settings = await getLoyaltySettings(client);
  const res = await client.query<{ pts: number }>(
    "SELECT COALESCE(sum(points), 0)::int AS pts FROM loyalty_ledger",
  );
  // customers_with_points counts only customers whose BALANCE is
  // positive (a customer who earned and spent back to zero is not one).
  const perCustomer = await client.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM (
       SELECT customer_id FROM loyalty_ledger
        GROUP BY customer_id HAVING sum(points) > 0
     ) s`,
  );
  const outstanding = int(res.rows[0]?.pts);
  return {
    outstanding_points: outstanding,
    value_paisa: outstanding * settings.point_value_paisa,
    customers_with_points: int(perCustomer.rows[0]?.n),
    enabled: settings.enabled,
    point_value_paisa: settings.point_value_paisa,
  };
}
