// DB access for the retail Top Selling ranking (Phase 5). Fetches
// the window's completed-sale lines once and hands them to the pure
// aggregation in lib/retail-top-selling.ts. Days are Asia/Karachi
// calendar days of retail_sales.created_at (the day-close rule).
import type { PoolClient } from "pg";
import { branchBatchWhereClause, resolveBranchStockScope } from "@/lib/branch-stock";
import { dateWindow } from "@/lib/retail-insights";
import {
  attachStockCover,
  computeTopSelling,
  topSellingTotals,
  type TopSellingItemRow,
  type TopSellingRow,
} from "@/lib/retail-top-selling";
import { shiftDateSql } from "@/lib/retail-shift-time";

/** The sentinel for products with a blank/NULL category. */
export const UNCATEGORISED = "uncategorised";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function fetchTopSelling(
  client: PoolClient,
  args: {
    tenantId: string;
    days: number;
    limit: number;
    departmentId?: string | null;
    category?: string | null;
    branchId?: string | null;
    /** Date filter (owner Dec 17, 2026): an explicit From/To
     *  window (Today / Yesterday / This month / custom) instead
     *  of the Last-N-days window. The daily sale rate keeps its
     *  formula — units ÷ window days — with the window length
     *  taken from the picked range. */
    from?: string | null;
    to?: string | null;
  },
): Promise<{ days: number; from: string; to: string; rows: TopSellingRow[]; totals: ReturnType<typeof topSellingTotals> }> {
  const endDate = args.to ?? todayInTenantTz();
  const from = args.from ?? dateWindow(endDate, args.days)[0];
  const windowDays =
    args.from && args.to
      ? Math.round(
          (Date.parse(`${args.to}T00:00:00Z`) -
            Date.parse(`${args.from}T00:00:00Z`)) /
            86_400_000,
        ) + 1
      : args.days;
  // Premium filters (owner Dec 7, 2026): narrow the ranking to one
  // department ("general" = lines carrying no department).
  const dept = args.departmentId ?? null;
  const values: unknown[] = [from, endDate];
  let deptClause = "";
  if (dept === "general") {
    deptClause = " AND p.department_id IS NULL";
  } else if (dept) {
    values.push(dept);
    deptClause = ` AND p.department_id = $${values.length}`;
  }
  // Fast moving items (owner Dec 8, 2026): narrow the ranking to
  // one category ("uncategorised" = blank/NULL category). The
  // category is free text on products — exact match, trimmed.
  const category = (args.category ?? "").trim();
  let categoryClause = "";
  if (category === UNCATEGORISED) {
    categoryClause = " AND (p.category IS NULL OR btrim(p.category) = '')";
  } else if (category !== "") {
    values.push(category);
    categoryClause = ` AND p.category = $${values.length}`;
  }
  // Branch Switcher (owner Dec 8, 2026): ?branch=<id> narrows the
  // ranking to one branch's sales; null (the "all" default) is the
  // pooled chain view. Sales follow the sales-report rule — strict
  // s.branch_id = $n, so a branch's ranking never counts another
  // branch's bills.
  const branchId = args.branchId ?? null;
  let branchClause = "";
  if (branchId !== null) {
    values.push(branchId);
    branchClause = ` AND s.branch_id = $${values.length}`;
  }
  const res = await client.query(
    `SELECT i.product_id, i.product_name, i.sale_id, i.base_qty,
            i.line_total_paisa, COALESCE(i.cost_paisa, p.cost_paisa, 0) AS cost_paisa, p.category
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE s.status = 'completed'
        AND ${shiftDateSql("s.created_at")} >= $1::date
        AND ${shiftDateSql("s.created_at")} <= $2::date${deptClause}${categoryClause}${branchClause}`,
    values,
  );
  const items: TopSellingItemRow[] = res.rows.map((r) => ({
    product_id: r.product_id as string,
    product_name: r.product_name as string,
    sale_id: r.sale_id as string,
    base_qty: num(r.base_qty),
    line_total_paisa: num(r.line_total_paisa),
    cost_paisa: num(r.cost_paisa ?? 0),
    category: typeof r.category === "string" ? r.category : "",
  }));
  const ranked = computeTopSelling(items, { limit: args.limit });
  // Current stock per ranked product, one query — the cover the
  // owner asked for (Dec 8, 2026): stock on hand ÷ daily sale rate.
  // Branch Switcher (Dec 8, 2026): the stock is scoped to the same
  // branch as the sales (location-based scope from lib/branch-stock;
  // the Main Branch keeps the legacy NULL pool), so this column
  // always matches the Stock screen's on-hand for the same branch —
  // the two can never disagree. Null branch ("all") stays pooled.
  const stockById = new Map<string, number>();
  if (ranked.length > 0) {
    const scope = await resolveBranchStockScope(client, args.tenantId, branchId);
    const stockClause = branchBatchWhereClause(scope, 2);
    const stockRes = await client.query(
      `SELECT product_id, SUM(qty_on_hand) AS qty
         FROM stock_batches
        WHERE product_id = ANY($1::uuid[])${stockClause.sql}
        GROUP BY product_id`,
      [ranked.map((r) => r.product_id), ...stockClause.params],
    );
    for (const r of stockRes.rows) {
      stockById.set(r.product_id as string, num(r.qty));
    }
  }
  const rows = attachStockCover(ranked, stockById, windowDays);
  return { days: windowDays, from, to: endDate, rows, totals: topSellingTotals(rows) };
}
