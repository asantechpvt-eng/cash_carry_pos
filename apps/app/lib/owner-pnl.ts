// Live Owner Profit & Loss (Train 36B) — the owner's profit picture
// computed from the LIVE operational figures, not the posted
// journal:
//
//   Sales        paid orders in the period (cogsReport's gross — the
//                same figure the Inventory COGS card ties to)
//   − Food cost  cogsReport: stock deductions + the Train-11 "Other"
//                recipe charges, reversals netted
//   = Gross profit
//   − Expenses   manual expenses + finalized-salary AUTO line
//                (lib/expense-management.ts). Stock purchases are
//                NOT in this line — their cost already flows through
//                Food cost; counting them again would double-count
//                (the design's central rule).
//   = Net Profit / (Loss)
//
// The posted journal P&L (Accounting → Post Day → P&L) remains the
// official record; this view is labelled "Live figures" and exists
// so the owner never has to post a day to see where the business
// stands. Every figure comes from a canonical source shared with
// another screen, so the numbers tie across the product.
//
// Period presets mirror the Accounting Dashboard's own bounds
// (lib/owner-dashboard.ts): "today" is the current trading day per
// TRADING_DAY_SQL — the canonical day definition, inherited from
// lib/orders-board.ts, never re-derived here.
import type { PoolClient } from "pg";
import { TRADING_DAY_SQL } from "@/lib/orders-board";
import { cogsReport } from "@/lib/inventory";
import {
  combineExpenseTotals,
  composePnl,
  finalizedSalaries,
  listExpenseCategories,
  manualExpenses,
  stockPurchasesPaisa,
  type SalarySheetFigure,
} from "@/lib/expense-management";

export type PnlPreset = "today" | "week" | "month" | "custom";

export interface PnlPeriod {
  preset: PnlPreset;
  from: string;
  to: string;
}

/** Resolve a preset to concrete dates using the dashboard's bounds
 *  semantics: today = current trading day; week = trading week start
 *  (Mon) through today; month = the 1st through today. */
export async function resolvePnlPeriod(
  client: PoolClient,
  preset: PnlPreset,
  custom: { from: string; to: string } | null,
): Promise<PnlPeriod> {
  if (preset === "custom") {
    if (!custom) throw new Error("custom preset needs from/to");
    return { preset, from: custom.from, to: custom.to };
  }
  const res = await client.query<{
    today: string; week_from: string; month_from: string;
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
  const r = res.rows[0];
  if (preset === "today") return { preset, from: r.today, to: r.today };
  if (preset === "week") return { preset, from: r.week_from, to: r.today };
  return { preset, from: r.month_from, to: r.today };
}

export interface PnlCategoryLine {
  category_id: string | null;
  name: string;
  total_paisa: number;
  auto: boolean;
}

export interface OwnerPnl {
  period: PnlPeriod;
  sales_paisa: number;
  paid_orders: number;
  food_cost_paisa: number;
  stock_cogs_paisa: number;
  other_cogs_paisa: number;
  gross_profit_paisa: number;
  expenses: {
    manual_paisa: number;
    salaries_paisa: number;
    total_paisa: number;
    by_category: PnlCategoryLine[];
  };
  net_profit_paisa: number;
  salary_sheets: SalarySheetFigure[];
  /** Informational only — shown on the dashboard with the note
   *  that it is NOT counted in Expenses (already in Food cost). */
  stock_purchases_paisa: number;
}

export async function ownerPnl(
  client: PoolClient,
  preset: PnlPreset,
  custom: { from: string; to: string } | null,
): Promise<OwnerPnl> {
  const period = await resolvePnlPeriod(client, preset, custom);
  const f = { from: period.from, to: period.to, branchId: null };
  const [cogs, manual, salaries, stockPurchases, categories] =
    await Promise.all([
      cogsReport(client, f),
      manualExpenses(client, f),
      finalizedSalaries(client, period.from, period.to),
      stockPurchasesPaisa(client, f),
      listExpenseCategories(client),
    ]);
  const totals = combineExpenseTotals({
    manual_paisa: manual.total_paisa,
    stock_purchases_paisa: stockPurchases,
    salaries_paisa: salaries.total_paisa,
  });
  const composed = composePnl({
    sales_paisa: cogs.gross_sales_paisa,
    food_cost_paisa: cogs.cogs_paisa,
    manual_expenses_paisa: totals.manual_paisa,
    salaries_paisa: totals.salaries_paisa,
  });
  const byCategory: PnlCategoryLine[] = manual.by_category.map((c) => ({
    category_id: c.category_id,
    name: c.name,
    total_paisa: c.total_paisa,
    auto: false,
  }));
  if (salaries.total_paisa > 0) {
    const salariesCat = categories.find(
      (c) => c.auto && c.name.trim().toLowerCase() === "salaries",
    );
    byCategory.push({
      category_id: salariesCat?.id ?? null,
      name: "Salaries",
      total_paisa: salaries.total_paisa,
      auto: true,
    });
    byCategory.sort((a, b) => b.total_paisa - a.total_paisa);
  }
  return {
    period,
    sales_paisa: composed.sales_paisa,
    paid_orders: cogs.paid_orders,
    food_cost_paisa: composed.food_cost_paisa,
    stock_cogs_paisa: cogs.stock_cogs_paisa,
    other_cogs_paisa: cogs.other_cogs_paisa,
    gross_profit_paisa: composed.gross_profit_paisa,
    expenses: {
      manual_paisa: totals.manual_paisa,
      salaries_paisa: totals.salaries_paisa,
      total_paisa: totals.pnl_expenses_paisa,
      by_category: byCategory,
    },
    net_profit_paisa: composed.net_profit_paisa,
    salary_sheets: salaries.sheets,
    stock_purchases_paisa: totals.stock_purchases_paisa,
  };
}
