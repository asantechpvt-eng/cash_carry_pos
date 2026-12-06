// Owner Clarity — server aggregation for the "at a glance" strip
// (pure helpers + provenance: lib/owner-glance.ts). Read-only; every
// figure is taken from the SAME source its home surface shows:
//
//   Sales      dailySales() (lib/reports.ts) summed over the period
//              — net = gross − refunds, the Daily Sales report total.
//   Stock in/  stock_movements value sums for the period's trading
//   out        days, split by sign. SQL sums the positive and the
//              negative values separately; feeding those two bucket
//              sums through sumStockInOut() classifies them exactly
//              as the per-row split would (Σ of positives is itself
//              positive, Σ of negatives negative), so the tested
//              pure helper is on the production path.
//   Expenses   the existing expense store (expenses +
//              expense_categories, status 'active', expense_date in
//              the period) — the Accounting → Expenses list's rows.
//   Profit     estimatedProfitPaisa() — Sales − Stock out −
//              Expenses, a LIVE estimate only; the posted journal
//              P&L is untouched and remains the official figure.
//
// Period bounds are computed in SQL on the Karachi CALENDAR with
// the exact query lib/owner-dashboard.ts bounds() uses: "today" is
// TRADING_DAY_SQL — the Asia/Karachi calendar date (midnight
// boundary; owner decision Oct 21, 2026, the retired 04:00 rule
// does not apply here); week = Monday → today and month = 1st →
// today are date_trunc on that same calendar date. Sales (via
// dailySales / reports tradingDayOf), stock movements (via the
// same tradingDayOf) and expenses (expense_date, a plain calendar
// date) therefore all describe the SAME calendar window for the
// same preset — one definition, shared with the dashboard below.

import type { PoolClient } from "pg";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import { dailySales, tradingDayOf } from "@/lib/reports";
import {
  estimatedProfitPaisa,
  glancePeriod,
  groupExpensesByCategory,
  sumExpensesPaisa,
  sumStockInOut,
  type ExpenseAmountRow,
  type GlancePreset,
  type GlanceRecentExpense,
  type OwnerGlanceData,
} from "@/lib/owner-glance";

export type { OwnerGlanceData } from "@/lib/owner-glance";

const int = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

export async function ownerGlance(
  client: PoolClient,
  preset: GlancePreset,
): Promise<OwnerGlanceData> {
  const b = await client.query<{
    today: string;
    week_from: string;
    month_from: string;
  }>(
    `SELECT (${TRADING_DAY_SQL})::text AS today,
            LEAST(
              date_trunc('week', (now() AT TIME ZONE 'Asia/Karachi'))::date,
              (${TRADING_DAY_SQL})
            )::text AS week_from,
            LEAST(
              date_trunc('month', (now() AT TIME ZONE 'Asia/Karachi'))::date,
              (${TRADING_DAY_SQL})
            )::text AS month_from`,
  );
  const period = glancePeriod(preset, {
    today: b.rows[0].today,
    weekFrom: b.rows[0].week_from,
    monthFrom: b.rows[0].month_from,
  });
  const { from, to } = period;

  // Sales — the Reports engine, verbatim: sum the per-day net
  // (gross − refunds) over the window's trading days.
  const sales = await dailySales(client, {
    from,
    to,
    branchId: null,
    cashierId: null,
  });
  const salesPaisa = sales.days.reduce((a, d) => a + d.totals.net_paisa, 0);

  // Stock in/out — movement values bucketed by trading day, split
  // by sign (see the header for why the bucket sums classify
  // identically to a per-row split).
  const day = tradingDayOf("m.created_at");
  const mov = await client.query<{ in_sum: unknown; out_sum: unknown }>(
    `SELECT COALESCE(SUM(m.value_paisa) FILTER (WHERE m.value_paisa > 0), 0)::bigint AS in_sum,
            COALESCE(SUM(m.value_paisa) FILTER (WHERE m.value_paisa < 0), 0)::bigint AS out_sum
       FROM stock_movements m
      WHERE ${day} >= $1::date AND ${day} <= $2::date`,
    [from, to],
  );
  const { stockInPaisa, stockOutPaisa } = sumStockInOut([
    int(mov.rows[0]?.in_sum),
    int(mov.rows[0]?.out_sum),
  ]);

  // Expenses — the recorded-expenses store, active rows only
  // (voided rows stay visible in Accounting's list with a status
  // filter; they are not money out and never counted here).
  const expRows = await client.query<ExpenseAmountRow>(
    `SELECT e.category_id, c.name AS category_name, e.amount_paisa
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
      WHERE e.status = 'active'
        AND e.expense_date >= $1::date
        AND e.expense_date <= $2::date`,
    [from, to],
  );
  const expensesPaisa = sumExpensesPaisa(expRows.rows);
  const expensesByCategory = groupExpensesByCategory(expRows.rows);

  const recent = await client.query<GlanceRecentExpense>(
    `SELECT e.id, e.expense_date::text AS expense_date,
            c.name AS category_name, e.note, e.amount_paisa,
            b.name AS branch_name, u.full_name AS created_by_name
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       JOIN branches b ON b.id = e.branch_id
       JOIN users u ON u.id = e.created_by
      WHERE e.status = 'active'
        AND e.expense_date >= $1::date
        AND e.expense_date <= $2::date
      ORDER BY e.expense_date DESC, e.created_at DESC
      LIMIT 10`,
    [from, to],
  );

  return {
    period,
    sales_paisa: salesPaisa,
    stock_in_paisa: stockInPaisa,
    stock_out_paisa: stockOutPaisa,
    expenses_paisa: expensesPaisa,
    estimated_profit_paisa: estimatedProfitPaisa(
      salesPaisa,
      stockOutPaisa,
      expensesPaisa,
    ),
    expenses_by_category: expensesByCategory,
    expenses_recent: recent.rows.map((r) => ({
      ...r,
      amount_paisa: int(r.amount_paisa),
    })),
  };
}
