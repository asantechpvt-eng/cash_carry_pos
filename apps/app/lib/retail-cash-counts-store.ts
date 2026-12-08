// DB access for retail cash counts (062, Wave 2 k3). All queries run
// inside the caller's withTenant transaction. Expected cash for a
// counter/day = the recorded float + that counter's completed pure
// CASH sales for the business date (Asia/Karachi calendar day of
// retail_sales.created_at — the day-close definition).
import type { PoolClient } from "pg";
import {
  computeCashVariancePaisa,
  computeExpectedCashPaisa,
  type CashCountInput,
} from "@/lib/retail-cash-counts";
import {
  summarizeDayClose,
  type DayCloseManualReturnRow,
  type DayCloseSaleRow,
} from "@/lib/retail-day-close";
import { cashYouShouldHavePaisa } from "@/lib/retail-day-close-easy";
import { splitLegsFromStored } from "@/lib/retail-split";
import { syncCashVarianceHit } from "@/lib/retail-cash-variance-hit-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function shape(row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const key of ["float_paisa", "counted_cash_paisa", "expected_cash_paisa", "variance_paisa"]) {
    if (out[key] !== null && out[key] !== undefined) out[key] = num(out[key]);
  }
  out.business_date =
    out.business_date instanceof Date
      ? out.business_date.toISOString().slice(0, 10)
      : String(out.business_date).slice(0, 10);
  return out;
}

export async function fetchCashCounts(
  client: PoolClient,
  businessDate: string,
  // (178, DoE Train B) Per-branch scope: a branch id lists only
  // that branch's counts; null/omitted lists the whole chain (the
  // old behaviour — a single-branch shop sees the same rows).
  branchId?: string | null,
): Promise<Record<string, unknown>[]> {
  const res = await client.query(
    `SELECT c.*, u.full_name AS counted_by_name
       FROM retail_cash_counts c
       LEFT JOIN users u ON u.id = c.counted_by
      WHERE c.business_date = $1::date
        ${branchId ? `AND c.branch_id = $2` : ""}
      ORDER BY c.counter_no, c.created_at`,
    branchId ? [businessDate, branchId] : [businessDate],
  );
  return res.rows.map((r) => shape(r));
}

/** Cash takings (completed, payment_method='cash') for one counter
 *  on one business date — the day-close expected-cash definition.
 *  Cash in hand is what the customer handed over, capped at the bill
 *  total (a partial sale's received amount is below the total, so
 *  only that part counts; change handed back is not cash in hand).
 *  Phase 2 (165): the same definition the day-close buckets use
 *  (lib/retail-day-close.ts cashInHand), so the cash count, the
 *  safe-drop cap and the Z slip never disagree with day-close over
 *  a partial cash sale. amount_received_paisa is NULL on rows
 *  written before the 145 backfill — COALESCE falls back to the
 *  total, the pre-145 behaviour. */
export async function fetchCounterCashSalesPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) A count's expected cash is its own
  // branch's cash sales — without this, two branches sharing a
  // counter number mixed each other's takings into one figure.
  // Null keeps the old chain-wide figure (legacy unscoped counts).
  branchId?: string | null,
): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(LEAST(COALESCE(amount_received_paisa, total_paisa), total_paisa)), 0) AS cash_paisa
       FROM retail_sales
      WHERE status = 'completed' AND payment_method = 'cash'
        AND counter_no = $2
        ${branchId ? `AND branch_id = $3` : ""}
        AND (created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
    branchId ? [businessDate, counterNo, branchId] : [businessDate, counterNo],
  );
  // (Dec 3, split clarity) A split bill's cash leg is cash in
  // the drawer too — day-close counts it in cash_paisa, so the
  // count's expected cash must include it or the drawer always
  // reads over on a split day.
  const splitRes = await client.query(
    `SELECT COALESCE(SUM((leg->>'amountPaisa')::bigint), 0) AS split_cash_paisa
       FROM retail_sales s
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(s.split_legs) = 'array' THEN s.split_legs ELSE '[]'::jsonb END
       ) AS leg
      WHERE s.status = 'completed' AND s.payment_method = 'split'
        AND leg->>'method' = 'cash'
        AND s.counter_no = $2
        ${branchId ? `AND s.branch_id = $3` : ""}
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
    branchId ? [businessDate, counterNo, branchId] : [businessDate, counterNo],
  );
  return num(res.rows[0]?.cash_paisa) + num(splitRes.rows[0]?.split_cash_paisa);
}

/** Sum of safe drops for one counter/day — the same query as
 *  fetchCounterSafeDropsPaisa in lib/retail-cash-movements-store.ts,
 *  kept local here so the two store modules do not import each
 *  other (the movements store already imports
 *  fetchCounterCashSalesPaisa from this file). */
async function fetchSafeDropsPaisa(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  // (178, DoE Train B) Same branch scope as the cash sales above —
  // safe drops carry branch_id (165), so a branch's expected cash
  // subtracts only its own drops.
  branchId?: string | null,
): Promise<number> {
  const res = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS drops_paisa
       FROM retail_cash_movements
      WHERE kind = 'safe_drop' AND counter_no = $2
        ${branchId ? `AND branch_id = $3` : ""}
        AND business_date = $1::date`,
    branchId ? [businessDate, counterNo, branchId] : [businessDate, counterNo],
  );
  return num(res.rows[0]?.drops_paisa);
}

/**
 * Submit a cash count. When a float-only row already exists for the
 * counter/date (counted_cash_paisa NULL), it is updated in place —
 * the float recorded at opening carries into the close. When the
 * submit carries a counted amount, expected + variance are
 * snapshotted onto the row at that moment and returned (the reveal).
 * (178, DoE Train B) The float-only lookup is per BRANCH: the old
 * (date, counter) lookup let branch B's count silently update
 * branch A's float-only row when both used counter 1. Expected
 * cash is the branch's own cash sales minus its own safe drops.
 */
export async function submitCashCount(
  client: PoolClient,
  tenantId: string,
  userId: string,
  input: CashCountInput,
  // (Day-close-easy) The easy Day Close button snapshots its own
  // expected figure ("Cash you should have" — float + cash sale +
  // money received − expenses − safe drops, computed by the close
  // route from the same figures the screen shows). When provided
  // it replaces the blind-count expected below; the blind submit
  // never passes it, so blind behaviour is unchanged.
  expectedOverridePaisa?: number | null,
): Promise<Record<string, unknown>> {
  const existing = await client.query(
    `SELECT * FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND branch_id IS NOT DISTINCT FROM $3
        AND counted_cash_paisa IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    [input.business_date, input.counter_no, input.branch_id],
  );
  const floatPaisa = input.float_paisa > 0
    ? input.float_paisa
    : existing.rowCount
      ? num(existing.rows[0].float_paisa)
      : 0;
  let expected: number | null = null;
  let variance: number | null = null;
  if (input.counted_cash_paisa !== null) {
    const cashSales = await fetchCounterCashSalesPaisa(client, input.business_date, input.counter_no, input.branch_id);
    // Phase 2 (165): cash already taken to the safe is no longer in
    // the drawer — expected = float + cash sales − safe drops. Bank
    // deposits do NOT reduce it (a deposit is the disposition of the
    // counted cash at close, shown on the Z report as counted −
    // deposit = cash retained).
    const drops = await fetchSafeDropsPaisa(client, input.business_date, input.counter_no, input.branch_id);
    expected =
      expectedOverridePaisa !== undefined && expectedOverridePaisa !== null
        ? expectedOverridePaisa
        : computeExpectedCashPaisa(floatPaisa, cashSales) - Math.max(drops, 0);
    variance = computeCashVariancePaisa(input.counted_cash_paisa, expected);
  }
  let row: Record<string, unknown>;
  if (existing.rowCount) {
    const res = await client.query(
      `UPDATE retail_cash_counts
          SET float_paisa = $2, counted_cash_paisa = $3,
              expected_cash_paisa = $4, variance_paisa = $5,
              counted_by = $6, note = COALESCE($7, note),
              branch_id = COALESCE($8, branch_id),
              denominations_paisa = $9, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [existing.rows[0].id, floatPaisa, input.counted_cash_paisa, expected, variance, userId, input.note, input.branch_id, input.denominations_paisa],
    );
    row = shape(res.rows[0]);
  } else {
    const res = await client.query(
      `INSERT INTO retail_cash_counts
         (tenant_id, branch_id, counter_no, business_date, float_paisa,
          counted_cash_paisa, expected_cash_paisa, variance_paisa, counted_by, note,
          denominations_paisa)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [tenantId, input.branch_id, input.counter_no, input.business_date, floatPaisa,
       input.counted_cash_paisa, expected, variance, userId, input.note,
       input.denominations_paisa],
    );
    row = shape(res.rows[0]);
  }
  // (207, owner Dec 8) The variance HITS the books: short -> one
  // linked Cash Shortage expense, extra -> one linked Cash Extra
  // income, balanced -> none. This is the one chokepoint both Day
  // Close save routes share, so no save path can skip the hit.
  // A closed month/period throws CashVarianceHitError and the
  // caller's transaction rolls the whole close back loudly.
  if (input.counted_cash_paisa !== null) {
    await syncCashVarianceHit(
      client,
      { tenantId, userId, pinVerified: false, role: null },
      {
        id: row.id as string,
        branch_id: (row.branch_id as string | null) ?? null,
        counter_no: num(row.counter_no),
        business_date: String(row.business_date).slice(0, 10),
        variance_paisa: variance,
        counted_by: userId,
      },
    );
  }
  return row;
}

export interface CounterDrawerExpected {
  float_paisa: number;
  cash_sale_paisa: number;
  money_received_paisa: number;
  expenses_paisa: number;
  safe_drops_paisa: number;
  /** float + cash sale + money received − expenses − safe drops. */
  expected_paisa: number;
}

/**
 * Per-counter expected-cash breakdown for the Cash Drawer Note
 * (200) — the SAME figures the easy close route
 * (POST /api/retail/day-close/close) snapshots as "Cash you
 * should have" for that counter, computed here from the same
 * queries so the note's live difference can never disagree with
 * the stored variance: the counter's sales aggregated by
 * summarizeDayClose (net of cash refunds), money received as the
 * day's total (it carries no counter in the data), expenses
 * branch-scoped when a branch is in scope, safe drops for this
 * counter, and the recorded opening float (a float-only count
 * row), else 0. Money received / expenses are day totals, so —
 * exactly like the close route — the breakdown is exact for the
 * single-counter shops this screen serves.
 */
export async function fetchCounterDrawerExpected(
  client: PoolClient,
  businessDate: string,
  counterNo: number,
  branchId?: string | null,
): Promise<CounterDrawerExpected> {
  const conditions: string[] = [
    "(s.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date",
    "s.counter_no = $2",
  ];
  const values: unknown[] = [businessDate, counterNo];
  if (branchId) {
    values.push(branchId);
    conditions.push(`s.branch_id = $${values.length}`);
  }
  const salesRes = await client.query(
    `SELECT s.branch_id, s.counter_no, s.cashier_user_id,
            s.status, s.payment_method,
            s.subtotal_paisa, s.discount_paisa, s.total_paisa,
            s.amount_received_paisa,
            s.returned_paisa, s.returned_refund_paisa,
            s.returned_credit_paisa, s.returned_gross_paisa,
            s.returned_discount_paisa, s.return_offset_paisa,
            s.split_legs
       FROM retail_sales s
      WHERE ${conditions.join(" AND ")}`,
    values,
  );
  const rows: DayCloseSaleRow[] = salesRes.rows.map((r) => ({
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: null,
    counter_no: num(r.counter_no),
    cashier_user_id: r.cashier_user_id as string,
    cashier_name: null,
    status: r.status as string,
    payment_method: r.payment_method as string,
    subtotal_paisa: num(r.subtotal_paisa),
    discount_paisa: num(r.discount_paisa),
    total_paisa: num(r.total_paisa),
    amount_received_paisa: num(r.amount_received_paisa),
    returned_paisa: num(r.returned_paisa),
    returned_refund_paisa: num(r.returned_refund_paisa),
    returned_credit_paisa: num(r.returned_credit_paisa),
    returned_gross_paisa: num(r.returned_gross_paisa),
    returned_discount_paisa: num(r.returned_discount_paisa),
    return_offset_paisa: num(r.return_offset_paisa),
    split_legs: splitLegsFromStored(r.split_legs),
  }));
  let manualReturns: DayCloseManualReturnRow[] = [];
  if (!branchId) {
    const mrRes = await client.query(
      `SELECT r.created_by AS cashier_user_id,
              u.full_name AS cashier_name,
              r.total_paisa, r.refund_paisa
         FROM retail_sale_returns r
         LEFT JOIN users u ON u.id = r.created_by
        WHERE r.sale_id IS NULL
          AND (r.created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
      [businessDate],
    );
    manualReturns = mrRes.rows.map((r) => ({
      cashier_user_id: r.cashier_user_id as string,
      cashier_name: (r.cashier_name as string | null) ?? null,
      total_paisa: num(r.total_paisa),
      refund_paisa: num(r.refund_paisa),
    }));
  }
  const cashSalePaisa = summarizeDayClose(rows, manualReturns).consolidated.cash_paisa;

  const receivedRes = await client.query(
    `SELECT COALESCE(-SUM(amount_paisa), 0) AS received
       FROM credit_transactions
      WHERE kind = 'payment'
        AND (created_at AT TIME ZONE 'Asia/Karachi')::date = $1::date`,
    [businessDate],
  );
  const moneyReceivedPaisa = num(receivedRes.rows[0]?.received);

  // (207) Cash Shortage hits are excluded: the shortage expense is
  // the variance itself, so counting it here would lower expected
  // cash by the short amount and chase its own tail on re-save.
  const expConditions: string[] = [
    "expense_date = $1::date",
    "status = 'active'",
    "source_cash_count_id IS NULL",
  ];
  const expValues: unknown[] = [businessDate];
  if (branchId) {
    expValues.push(branchId);
    expConditions.push(`branch_id = $${expValues.length}`);
  }
  const expRes = await client.query(
    `SELECT COALESCE(SUM(amount_paisa), 0) AS total
       FROM expenses WHERE ${expConditions.join(" AND ")}`,
    expValues,
  );
  const expensesPaisa = num(expRes.rows[0]?.total);

  const safeDropsPaisa = await fetchSafeDropsPaisa(client, businessDate, counterNo, branchId ?? null);

  const floatRes = await client.query(
    `SELECT float_paisa FROM retail_cash_counts
      WHERE business_date = $1::date AND counter_no = $2
        AND branch_id IS NOT DISTINCT FROM $3
      ORDER BY created_at DESC LIMIT 1`,
    [businessDate, counterNo, branchId ?? null],
  );
  const floatPaisa = floatRes.rowCount ? num(floatRes.rows[0].float_paisa) : 0;

  return {
    float_paisa: floatPaisa,
    cash_sale_paisa: cashSalePaisa,
    money_received_paisa: moneyReceivedPaisa,
    expenses_paisa: expensesPaisa,
    safe_drops_paisa: safeDropsPaisa,
    expected_paisa: cashYouShouldHavePaisa({
      floatPaisa,
      cashSalePaisa,
      moneyReceivedPaisa,
      expensesPaisa,
      safeDropsPaisa,
    }),
  };
}
