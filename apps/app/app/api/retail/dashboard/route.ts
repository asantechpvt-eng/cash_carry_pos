import { NextResponse } from "next/server";
import { splitLegsFromStored } from "@/lib/retail-split";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchMyPermissions, requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  buildXonaDailySeries,
  grossProfitEstimatePaisa,
  groupXonaWeeks,
  summarizeBusinessPeriods,
  summarizeRetailSales,
  sumXonaMonth,
  todayItemsSold,
  topXonaProducts,
  xonaMonthBounds,
  type RetailReportSaleRow,
  type XonaDailyItemRow,
  type XonaDailySaleRow,
} from "@/lib/retail-dashboard";
import { isOverLimit } from "@/lib/retail-credit";
import { fetchManualExpenseTotalPaisa } from "@/lib/retail-expenses-store";
import { fetchStockSummary } from "@/lib/retail-stock-store";
import {
  fetchPerBranchCredit,
  fetchPerBranchStockValue,
} from "@/lib/retail-consolidated-store";
import {
  fetchSupplierLedger,
  fetchTotalPayablePaisa,
} from "@/lib/retail-supplier-ledger-store";
import { resolveBranchStockScope } from "@/lib/branch-stock";
import { fetchDrawerAttribution, manualReturnRows } from "@/lib/retail-drawer-attribution-store";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { parseDateRange, shiftIsoDays } from "@/lib/retail-date-filter";
import { ensureTillCounterNo } from "@/lib/retail-till-identity-store";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { autoClosePendingDays } from "@/lib/retail-pending-day-close-db";
import {
  returnedRefundElsewhereExprSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import {
  canonicalCurrentSessionRows,
  counterHistoryMoneyBySession,
  counterHistoryMovementBuckets,
  counterHistorySaleBuckets,
  counterSessionKey,
  dedupeCounterHistoryRows,
  moneyTargetRowIds,
  normalizeSessionStatuses,
  sessionDrawerExpectedPaisa,
  summarizeCounterHistory,
  synthesizeMissingSessionRows,
  type CounterHistoryMovementBucket,
  type CounterSessionHistoryRow,
  type CounterSessionWindow,
} from "@/lib/retail-counter-history";
import { cashCountOriginForRuntime } from "@/lib/retail-cash-counts-store";

// GET /api/retail/dashboard?branch=<id|all> — the Retail Owner
// Dashboard (Retail POS C3): today's sales, the gross profit
// ESTIMATE, stock position, credit position, the last 10 sales, and
// today's totals by branch and by counter. Owner/supervisor only,
// gated on retail_counter (whose check runs the 035 business-type
// gate first) — plus, for bakery / department_store tenants only
// (Phase B/D2), the cashier, scoped to their own branch + their own
// sales (see the scope note below); plain-retail cashiers keep the
// old rule and are refused, exactly as before.
//
// Branch picker (Phase B/D2, spec §3.6): ?branch=<id> narrows the
// SALES figures (today's totals, the profit estimate, recent sales
// and the Xona month series) to one branch; ?branch=all (the
// default) is the chain-consolidated view, and owner/supervisor
// see the chain total = Σ branches. The response carries the
// tenant's branches so the UI renders the picker only when the
// tenant has more than one branch — a single-branch bakery never
// sees a picker. Stock value, credit outstanding and Total Expense
// stay chain-wide in D2 (they have no per-branch dimension yet —
// per-branch stock/credit is D5 consolidated-report work); the
// per-branch KPI cards are sales_by_branch, which IS branch-split.
//
// Reconciliation — every figure names its source:
//   today.*          retail_sales for the Karachi calendar day,
//                    aggregated by lib/retail-day-close via
//                    lib/retail-dashboard (the day-close figures).
//   gross_profit_estimate_paisa
//                    today.total_paisa − Σ(retail_sale_items.base_qty
//                    × products.cost_paisa) for today's completed
//                    sales. An ESTIMATE: cost is the product's
//                    CURRENT cost, not a sale-time snapshot.
//   xona.*          Xona-style month view (Phase 1): this month's
//                    Total Sale / Total Profit (estimate) / Pending
//                    Payment / Total Expense KPI cards, the daily
//                    series (last 30 Karachi days), this month's
//                    Monday–Sunday weekly bars, the month vs last
//                    month summary, and the top 5 products by revenue
//                    over the last 30 days. All of it derives in
//                    lib/retail-dashboard from the SAME completed-sale
//                    rows the day close aggregates (range query below)
//                    plus the shared expenses table, so the KPI cards,
//                    charts and monthly panel reconcile with each
//                    other by construction. Pending Payment is the
//                    credit ledger's total outstanding (the same
//                    figure as credit.total_outstanding_paisa — a
//                    balance has no month). Total Expense is the
//                    month's ACTIVE manual expenses, excluding the
//                    AUTO categories (Salaries, Stock Purchases — the
//                    same rule lib/expense-management's manualExpenses
//                    applies), summed directly so no 500-row cap can
//                    undercount it. Profit is the estimate: sales
//                    minus lines at CURRENT product cost.
//   business.*      Business Overview (Xona §3a), above the Xona
//                    month view: Yesterday / Last 7 Days / This Month /
//                    This Year sale + profit (estimate) + bills, each
//                    bucketed from the SAME daily series as xona.* so
//                    This Month here equals the Total Sale card;
//                    Today's Performance (today's sales, profit
//                    estimate, items sold = Σ base_qty of today's
//                    completed-sale lines, bills); balances —
//                    customers to get (Σ positive per-customer credit
//                    balances; a negative balance is money we owe the
//                    customer, so it never reduces what is owed to
//                    us — unlike xona.pending_payment, which is the
//                    net ledger total), suppliers to give (Σ positive
//                    per-supplier payables from the supplier ledger,
//                    linked + unlinked names), total expenses ALL
//                    TIME (all active expenses, every category —
//                    unlike the month card, which excludes the AUTO
//                    Salaries / Stock Purchases categories), and
//                    stock value at batch cost (No Profit — the same
//                    figure as stock.stock_value_paisa); stock —
//                    on-hand stock valued at sale prices (With
//                    Profit), at wholesale prices (Wholesale Profit —
//                    a value, not a profit), and the profit after
//                    selling it all at sale / wholesale prices (each
//                    value minus batch cost). Products with no
//                    wholesale price contribute 0 to the wholesale
//                    value. Profit is the estimate everywhere.
//   stock.*          stock_batches via lib/retail-stock-store
//                    fetchStock — the same rows and classification
//                    (lib/retail-stock constants) as /api/retail/stock:
//                    stock_value_paisa = Σ(batch qty × batch cost).
//   stock_by_branch  (Phase B/D5) per-branch stock value, same
//                    batches valued at batch cost; a cashier-scoped
//                    view shows only their own branch.
//   credit.*         credit_transactions: total_outstanding_paisa =
//                    SUM(amount_paisa) over the whole ledger.
//   credit_by_branch (Phase B/D5) per-branch credit outstanding —
//                    credit sales carry their sale's branch, and
//                    payments settle the oldest lots first (FIFO,
//                    lib/retail-consolidated.ts); payments with no
//                    open lot sit in credit_unallocated_paisa so
//                    Σ branches + unallocated == the total exactly.
//
// Day boundary: the Asia/Karachi calendar day, with the exact
// expression the day-close API uses, so this dashboard and the day
// close always agree on which sales are "today".
const ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;
// (D2) Bakery / department-store cashiers may read the dashboard
// scoped to their own branch; retail keeps owner/supervisor-only.
const CHAIN_ROLES = ["owner", "supervisor", "cashier"] as const;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}


export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "dashboard");
  if (moduleDenied) return moduleDenied;

  const searchParams = new URL(req.url).searchParams;
  const branchParam = searchParams.get("branch");
  const section = searchParams.get("section");
  for (const [f, t] of [["from", "to"], ["ch_from", "ch_to"]] as const) {
    if (searchParams.get(f) || searchParams.get(t)) {
      const chk = parseDateRange(searchParams.get(f) ?? searchParams.get(t), searchParams.get(t) ?? searchParams.get(f), "2000-01-01");
      if ("error" in chk) return badRequest(chk.error);
    }
  }
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;

  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );

  const isChain =
    meta.businessType === "bakery" ||
    meta.businessType === "department_store";
  const denied = await requireRole(
    session,
    isChain ? [...CHAIN_ROLES] : [...ROLES],
  );
  if (denied) return denied;
  // Chain cashiers keep their dashboard (sell tick); everyone else
  // needs the reports tick.
  const permDenied = isChain
    ? await requireAnyPermission(session, ["sell", "reports_view"])
    : searchParams.get("ch_from")
      ? await requireAnyPermission(session, ["reports_view", "report:counter-sessions"])
      : await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }

  const role = await sessionRole(session);
  const myPermissions = await fetchMyPermissions(session);
  const canSeeProfit = myPermissions.includes("profit_view");
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId,
    requestedAll: branchParam === "all",
    permissions: myPermissions,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  const data = await withTenant(session.tenantId, async (client) => {
    // (231, owner Dec 10) Today = current SHIFT date (07:00-03:00).
    const shift = await fetchShiftSettings(client);
    const date = currentShiftDate(new Date(), shift);
    // (Owner Dec 31, 2026 — Auto Close, default ON) The
    // dashboard is the first read after login: run the full
    // sweep first (forgotten shifts + still-pending days), so
    // Counter History and every figure below already show the
    // settled truth. Explicit OFF = no-op; a sweep failure
    // never blocks the dashboard.
    await autoClosePendingDays(client, {
      tenantId: session.tenantId,
      userId: session.userId,
      shift,
      today: date,
    }).catch(() => {});
    // (owner Dec 17) Date filter: ?from&to drives the selected
    // performance cards; ?ch_from&ch_to drives Counter History
    // cards + Session History (default last 30 shift days).
    const parsedRange = parseDateRange(searchParams.get("from"), searchParams.get("to"), date);
    if ("error" in parsedRange) throw new Error(parsedRange.error);
    const selRange = parsedRange.range;
    const parsedCh = parseDateRange(
      searchParams.get("ch_from") ?? shiftIsoDays(date, -29),
      searchParams.get("ch_to") ?? date,
      date,
    );
    if ("error" in parsedCh) throw new Error(parsedCh.error);
    const chRange = parsedCh.range;
    // The scope predicate the sales queries share (parameterised —
    // branchId/cashierUserId are validated above, but the queries
    // still bind them): a scoped (cashier) view filters to the
    // cashier's own branch AND their own sales; an owner/supervisor
    // view filters to the picked branch, or to nothing (all
    // branches) when none is picked. Appends to the caller's
    // values array and returns the AND-fragment to splice in.
    // (Mix3 B) A counter's dashboard is their COUNTER's drawer
    // (My Today definition), not only bills they personally
    // punched: an owner-punched bill at Counter 1 is in Counter
    // 1's drawer and must show here, or dashboard != My Today.
    const ownTillCounterNo = scope.cashierScoped
      ? await ensureTillCounterNo(client, session.tenantId, session.userId)
      : null;
    const scopeWhere = (values: unknown[], alias = "s"): string => {
      let sql = "";
      if (scope.branchId !== null) {
        values.push(scope.branchId);
        sql += ` AND ${alias}.branch_id = $${values.length}`;
      }
      if (ownTillCounterNo !== null) {
        values.push(ownTillCounterNo);
        sql += ` AND ${alias}.counter_no = $${values.length}`;
      } else if (scope.cashierUserId !== null) {
        values.push(scope.cashierUserId);
        sql += ` AND ${alias}.cashier_user_id = $${values.length}`;
      }
      return sql;
    };
    // Manual/cross refunds for a range, scoped like the sales:
    // counter view = own till's refunds only.
    const manualFor = async (from: string, to: string) => {
      const attr = await fetchDrawerAttribution(client, from, to, scope.branchId);
      const rows = manualReturnRows(attr);
      return ownTillCounterNo === null
        ? rows
        : rows.filter((mr) => mr.counter_no === ownTillCounterNo);
    };
    const todayParams: unknown[] = [date];
    const todayScopeSql = scopeWhere(todayParams);
    const salesRes = await client.query(
      `SELECT s.id, s.branch_id, b.name AS branch_name,
              s.counter_no, s.cashier_user_id,
              u.full_name AS cashier_name,
              s.status, s.payment_method, s.payment_status, s.split_legs,
              s.subtotal_paisa, s.discount_paisa, s.total_paisa,
              s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa,
              s.returned_credit_paisa, s.returned_gross_paisa,
              s.returned_discount_paisa, s.return_offset_paisa,
              ${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa,
              ${voidRefundElsewhereSql(shift)},
              s.created_at
         FROM retail_sales s
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE ${shiftDateSql("s.created_at", shift)} = $1::date${todayScopeSql}
        ORDER BY s.created_at ASC, s.id ASC`,
      todayParams,
    );
    const rows: RetailReportSaleRow[] = salesRes.rows.map((r) => ({
      counter_no: num(r.counter_no),
      cashier_user_id: r.cashier_user_id as string,
      cashier_name: (r.cashier_name as string | null) ?? null,
      status: r.status as string,
      payment_method: r.payment_method as string,
      payment_status: (r.payment_status as string | null) ?? null,
      split_legs: splitLegsFromStored(r.split_legs),
      subtotal_paisa: num(r.subtotal_paisa),
      discount_paisa: num(r.discount_paisa),
      total_paisa: num(r.total_paisa),
      amount_received_paisa: num(r.amount_received_paisa),
      returned_paisa: num(r.returned_paisa),
      returned_refund_paisa: num(r.returned_refund_paisa),
      returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
      void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
      returned_credit_paisa: num(r.returned_credit_paisa),
      returned_gross_paisa: num(r.returned_gross_paisa),
      returned_discount_paisa: num(r.returned_discount_paisa),
      return_offset_paisa: num(r.return_offset_paisa),
      branch_id: r.branch_id as string,
      branch_name: (r.branch_name as string | null) ?? null,
      sale_date: date,
    }));

    const todayManual = await manualFor(date, date);
    const byBranch = summarizeRetailSales(rows, "branch", todayManual);
    const byCounter = summarizeRetailSales(rows, "counter", todayManual);
    const totals = byBranch.totals;

    // Gross profit estimate inputs: today's COMPLETED sales' lines
    // at each product's current cost (see the header note).
    const itemsParams: unknown[] = [date];
    const itemsRes = await client.query(
      `SELECT i.base_qty, p.cost_paisa
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
         JOIN products p ON p.id = i.product_id
        WHERE s.status = 'completed'
          AND ${shiftDateSql("s.created_at", shift)} = $1::date${scopeWhere(itemsParams)}`,
      itemsParams,
    );
    const grossProfitEstimate = grossProfitEstimatePaisa(
      totals.total_paisa,
      itemsRes.rows.map((r) => ({
        base_qty: num(r.base_qty),
        cost_paisa: num(r.cost_paisa),
      })),
    );

    // (speed round 2) Stock figures in SQL — no full-catalog read.
    // (Mix audit Dec 17, B6) A branch-bound viewer (cashier /
    // supervisor / accountant, or owner picked a branch) sees
    // that branch's stock value and counts, not the chain's.
    const stockScope = scope.branchId
      ? await resolveBranchStockScope(client, session.tenantId, scope.branchId)
      : null;
    const stockSummary = await fetchStockSummary(
      client,
      undefined,
      undefined,
      stockScope,
    );
    const stock = {
      total_products: stockSummary.total_products,
      stock_value_paisa: canSeeProfit ? stockSummary.stock_value_paisa : null,
      low_stock_count: stockSummary.low_stock_count,
      expiring_soon_count: stockSummary.expiring_soon_count,
      expired_count: stockSummary.expired_count,
      low_stock_items: stockSummary.low_stock_items,
      expiring_items: stockSummary.expiring_items,
    };

    // Credit position: per-customer ledger sums (the ledger IS the
    // balance — 039), classified with lib/retail-credit's rule.
    // customers_to_get sums only POSITIVE balances: a customer who
    // overpaid holds our money the other way and never reduces what
    // other customers owe us.
    // (Mix audit Dec 17, B6) Branch-bound viewer: only credit
    // stamped to their branch (sale branch, else entry branch).
    const creditRes = await client.query(
      `SELECT c.id, c.credit_limit_paisa,
              COALESCE(SUM(t.amount_paisa), 0) AS outstanding_paisa
         FROM customers c
         JOIN credit_transactions t ON t.customer_id = c.id
         LEFT JOIN retail_sales s ON s.id = t.sale_id
        WHERE ($1::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $1)
        GROUP BY c.id, c.credit_limit_paisa`,
      [scope.branchId],
    );
    let totalOutstanding = 0;
    let customersToGet = 0;
    let customersOverLimit = 0;
    let customersWithBalance = 0;
    for (const r of creditRes.rows) {
      const outstanding = num(r.outstanding_paisa);
      totalOutstanding += outstanding;
      if (outstanding > 0) {
        customersToGet += outstanding;
        customersWithBalance += 1;
      }
      if (isOverLimit(outstanding, num(r.credit_limit_paisa))) {
        customersOverLimit += 1;
      }
    }

    // (Phase B/D5) Per-branch stock value + credit outstanding.
    // A scoped (cashier) view narrows both to their own branch.
    const stockByBranchAll = await fetchPerBranchStockValue(client, meta.branches);
    const creditByBranchAll = await fetchPerBranchCredit(client, meta.branches);
    const stockByBranch = (
      scope.branchId === null
        ? stockByBranchAll
        : stockByBranchAll.filter((s) => s.branch_id === scope.branchId)
    ).map((row) =>
      canSeeProfit ? row : { ...row, stock_value_paisa: null },
    );
    const creditByBranch =
      scope.branchId === null
        ? creditByBranchAll.per_branch
        : creditByBranchAll.per_branch.filter((c) => c.branch_id === scope.branchId);

    // Xona section (Phase 1): the range's completed sales + their
    // lines, from the first day of last month through today — one
    // row set feeds the daily series, the month totals, the weekly
    // bars and the top products, so they cannot disagree. The range
    // starts at Jan 1 when that is earlier (the Business Overview's
    // This Year bucket needs the whole year); in January the range
    // starts at Dec 1 of last year instead, so the previous month
    // still compares.
    const bounds = xonaMonthBounds(date);
    const yearStart = `${date.slice(0, 4)}-01-01`;
    const rangeStart =
      bounds.prevMonthStart < yearStart
        ? bounds.prevMonthStart
        : yearStart;
    const rangeParams: unknown[] = [rangeStart, date];
    const rangeSalesRes = await client.query(
      `SELECT ${shiftDateSql("created_at", shift)}::text AS sale_date,
              status, total_paisa, returned_paisa
         FROM retail_sales
        WHERE ${shiftDateSql("created_at", shift)} >= $1::date
          AND ${shiftDateSql("created_at", shift)} <= $2::date${scopeWhere(rangeParams, "retail_sales")}`,
      rangeParams,
    );
    const rangeSales: XonaDailySaleRow[] = rangeSalesRes.rows.map((r) => ({
      date: String(r.sale_date).slice(0, 10),
      status: r.status as string,
      total_paisa: num(r.total_paisa),
      returned_paisa: num(r.returned_paisa),
    }));
    const rangeItemsParams: unknown[] = [rangeStart, date];
    const rangeItemsRes = await client.query(
      `SELECT ${shiftDateSql("s.created_at", shift)}::text AS sale_date,
              i.product_id, i.product_name, i.base_qty,
              p.cost_paisa, i.line_total_paisa
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
         JOIN products p ON p.id = i.product_id
        WHERE s.status = 'completed'
          AND ${shiftDateSql("s.created_at", shift)} >= $1::date
          AND ${shiftDateSql("s.created_at", shift)} <= $2::date${scopeWhere(rangeItemsParams)}`,
      rangeItemsParams,
    );
    const rangeItems: XonaDailyItemRow[] = rangeItemsRes.rows.map((r) => ({
      date: String(r.sale_date).slice(0, 10),
      product_id: r.product_id as string,
      product_name: r.product_name as string,
      base_qty: num(r.base_qty),
      cost_paisa: num(r.cost_paisa),
      line_total_paisa: num(r.line_total_paisa),
    }));
    const dailySeries = buildXonaDailySeries({
      sales: rangeSales,
      items: rangeItems,
      from: rangeStart,
      to: date,
      manualReturns: await manualFor(rangeStart, date),
    });
    const monthPrefix = date.slice(0, 7);
    const monthTotal = sumXonaMonth(dailySeries, monthPrefix);
    const prevMonthTotal = sumXonaMonth(
      dailySeries,
      bounds.prevMonthStart.slice(0, 7),
    );
    const monthDays = Number(date.slice(8, 10));
    // Total Expense: the month's active manual expenses (AUTO
    // categories excluded — the manualExpenses rule, as a direct
    // SUM so no row cap can undercount it). Shared with the
    // Expenses page (lib/retail-expenses-store.ts
    // fetchManualExpenseTotalPaisa, same predicate, same bounds)
    // so the dashboard month total and the page's This Month
    // total are one definition, not two.
    const totalExpensePaisa = await fetchManualExpenseTotalPaisa(client, {
      from: bounds.monthStart,
      to: date,
      branchId: scope.branchId,
    });
    const thirtyDaysAgo = dailySeries[Math.max(0, dailySeries.length - 30)]?.date ?? date;

    // Business Overview (Xona §3a): period buckets from the daily
    // series above, today's items sold from the range's lines, and
    // the balance + stock figures.
    const businessPeriods = summarizeBusinessPeriods(dailySeries, date);
    const itemsSoldToday = todayItemsSold(rangeItems, date);

    // Suppliers to give — the total outstanding supplier payable,
    // the A-05 figure exactly (fetchTotalPayablePaisa: Σ signed
    // remaining balances over the supplier ledger, GRN payables
    // minus payments and returns, all-time and chain-wide, linked
    // suppliers + unlinked GRN/RTV names). The dashboard card, the
    // counter header, the Suppliers page total and A-05 must agree
    // to the paisa, so the dashboard uses the shared helper, not
    // its own positives-only sum (a negative per-supplier balance
    // is money that supplier owes us and nets here, exactly as
    // A-05 does).
    const suppliersToGive =
      scope.branchId === null
        ? await fetchTotalPayablePaisa(client)
        : (await fetchSupplierLedger(client, null, { branchId: scope.branchId }))
            .reduce((sum, r) => sum + r.summary.remainingBalancePaisa, 0);

    // Total expenses, ALL TIME: every active expense, every
    // category (no AUTO exclusion here — this is the all-time total,
    // not the manual-expenses month figure above).
    const allTimeExpenseRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total_paisa
         FROM expenses
        WHERE status = 'active'
          AND ($1::uuid IS NULL OR branch_id = $1)`,
      [scope.branchId],
    );
    const totalExpenseAllTimePaisa = num(
      allTimeExpenseRes.rows[0]?.total_paisa ?? 0,
    );

    // (223, owner Dec 10) Counter money in/out TODAY on the
    // dashboard too: cash expenses out, till receiving in, and the
    // drawer's expected cash — same branch scope + same figures as
    // Shift Close / My Today.
    const tillVals: unknown[] = [date];
    const tillBranch = scope.branchId !== null
      ? ` AND branch_id = $${tillVals.push(scope.branchId)}`
      : "";
    // (Mix audit Dec 17, B6) A cashier's sales are own-sales
    // scoped, but till money was whole-branch: own sales minus
    // every counter's expenses never tied to their drawer. For a
    // cashier, expenses / supplier payments / customer receipts
    // come from drawer attribution for THEIR till only (the My
    // Today definition), movements filter to their counter.
    const tillCounter = ownTillCounterNo !== null
      ? ` AND counter_no = $${tillVals.push(ownTillCounterNo)}`
      : "";
    const ownTillMoney = async (from: string, to: string) => {
      if (ownTillCounterNo === null) return null;
      const attr = await fetchDrawerAttribution(client, from, to, scope.branchId);
      const triples = attr.sessions.map((x) => ({
        branch_id: x.branch_id ?? null,
        counter_no: x.counter_no,
        business_date: x.business_date,
      }));
      const buckets = counterHistoryMoneyBySession(
        attr.entries,
        attr.sessions,
        attr.actorSaleCounters,
        triples,
      );
      const total = {
        expenses_paisa: 0,
        supplier_payments_paisa: 0,
        customer_receipts_paisa: 0,
      };
      for (const [key, bucket] of buckets) {
        const [branchId, counterNo] = key.split("::");
        if (Number(counterNo) !== ownTillCounterNo) continue;
        if (scope.branchId !== null && branchId !== scope.branchId) continue;
        total.expenses_paisa += bucket.expenses_paisa;
        total.supplier_payments_paisa += bucket.supplier_payments_paisa;
        total.customer_receipts_paisa += bucket.customer_receipts_paisa;
      }
      return total;
    };
    const todayOwnMoney = await ownTillMoney(date, date);
    const tillExpRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total FROM expenses
        WHERE expense_date = $1::date AND status = 'active'
          AND paid_from = 'cash' AND source_cash_count_id IS NULL${tillBranch}`,
      tillVals.slice(0, scope.branchId !== null ? 2 : 1),
    );
    const tillRecRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date AND kind = 'receiving' AND payment_method = 'cash'${tillBranch}${tillCounter}`,
      tillVals,
    );
    const todayCashExpensesPaisa =
      todayOwnMoney?.expenses_paisa ?? num(tillExpRes.rows[0]?.total);
    const todayReceivingPaisa = num(tillRecRes.rows[0]?.total);
    const tillOwnerOutRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa), 0) AS total
         FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} = $1::date AND kind = 'owner_cash_out' AND payment_method = 'cash'${tillBranch}${tillCounter}`,
      tillVals,
    );
    const todayOwnerCashOutPaisa = num(tillOwnerOutRes.rows[0]?.total);
    // Cash ledger money today: supplier payments out of the
    // drawer, customer receipts into it (complete test Dec 10).
    const tillSupRes = await client.query(
      `SELECT COALESCE(SUM(-amount_paisa), 0) AS total
         FROM supplier_transactions
        WHERE kind = 'payment' AND payment_method = 'cash'
          AND ${shiftDateSql("created_at", shift)} = $1::date${tillBranch}`,
      tillVals.slice(0, scope.branchId !== null ? 2 : 1),
    );
    const tillCustRes = await client.query(
      `SELECT COALESCE(SUM(-amount_paisa), 0) AS total
         FROM credit_transactions
        WHERE kind = 'payment' AND payment_method = 'cash'
          AND ${shiftDateSql("created_at", shift)} = $1::date${tillBranch}`,
      tillVals.slice(0, scope.branchId !== null ? 2 : 1),
    );
    const todaySupplierCashPaisa =
      todayOwnMoney?.supplier_payments_paisa ?? num(tillSupRes.rows[0]?.total);
    const todayCustomerCashPaisa =
      todayOwnMoney?.customer_receipts_paisa ?? num(tillCustRes.rows[0]?.total);

    // Stock values: same per-product rounding as
    // summarizeStockValues, aggregated in SQL (fetchStockSummary).
    const stockValues = {
      cost_value_paisa: stockSummary.stock_value_paisa,
      value_with_profit_paisa: stockSummary.retail_value_paisa,
      wholesale_profit_paisa: stockSummary.wholesale_value_paisa,
      profit_after_sale_paisa:
        stockSummary.retail_value_paisa - stockSummary.stock_value_paisa,
      profit_after_sale_wholesale_paisa:
        stockSummary.wholesale_value_paisa - stockSummary.stock_value_paisa,
    };

    const recentSales = [...salesRes.rows]
      .slice(-10)
      .reverse()
      .map((r) => ({
        id: r.id as string,
        created_at:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : String(r.created_at),
        branch_id: r.branch_id as string,
        branch_name: (r.branch_name as string | null) ?? null,
        counter_no: num(r.counter_no),
        cashier_user_id: r.cashier_user_id as string,
        cashier_name: (r.cashier_name as string | null) ?? null,
        status: r.status as string,
        payment_method: r.payment_method as string,
        payment_status: (r.payment_status as string | null) ?? null,
        split_legs: splitLegsFromStored(r.split_legs),
        total_paisa: num(r.total_paisa),
      }));

    const stripGroup = (
      report: typeof byBranch,
    ): Record<string, unknown>[] =>
      report.rows.map((r) => ({
        branch_id: r.branch_id,
        branch_name: r.branch_name,
        counter_no: r.counter_no,
        bills: r.bills,
        gross_sales_paisa: r.gross_sales_paisa,
        returns_paisa: r.returns_paisa,
        net_sales_paisa: r.net_sales_paisa,
        gross_paisa: r.gross_paisa,
        discount_paisa: r.discount_paisa,
        total_paisa: r.total_paisa,
        cash_paisa: r.cash_paisa,
        card_paisa: r.card_paisa,
        credit_paisa: r.credit_paisa,
        split_paisa: r.split_paisa,
      }));

    // Section isolation (owner Dec 23): Dashboard overview par
    // Counter History ki 30-day heavy queries nahi chalengi;
    // Counter History page section=counter_history bhejta hai.
    let counterHistoryFull: CounterSessionHistoryRow[] = [];
    let currentSessions: CounterSessionHistoryRow[] = [];
    let counterHistoryTruncated = false;
    const HIST_LIMIT = 2000;
    if (section !== "overview") {
      // Counter History tab (owner Dec 16): har counter/system ki
      // session history alag — last 30 shift days, one row per
      // (branch, counter, date) session with that session's own
      // sales matched by the same triple. Branch scope applies;
      // a cashier-scoped view sees only sessions they opened.
      const histVals: unknown[] = [chRange.from, chRange.to];
      let histWhere = "c.business_date >= $1::date AND c.business_date <= $2::date";
      if (scope.branchId !== null) {
        histVals.push(scope.branchId);
        histWhere += ` AND c.branch_id = $${histVals.length}`;
      }
      if (scope.cashierUserId !== null) {
        histVals.push(scope.cashierUserId);
        histWhere += ` AND c.opened_by = $${histVals.length}`;
      }
      // (Mix audit Dec 17, B10) Fetch one past the cap so a
      // truncated history is flagged, never silent.
      // HIST_LIMIT upar defined hai
      const histRes = await client.query(
        `SELECT c.id, c.branch_id, b.name AS branch_name, c.counter_no,
                c.origin,
                c.business_date::text AS business_date,
                c.float_paisa, c.counted_cash_paisa, c.expected_cash_paisa,
                c.variance_paisa, c.deposit_paisa, c.next_float_paisa,
                c.opened_at, c.closed_at, c.created_at, c.auto_closed,
                ou.full_name AS opened_by_name, ou.email AS opened_by_username,
                cu.full_name AS counted_by_name
           FROM retail_cash_counts c
           LEFT JOIN branches b ON b.id = c.branch_id
           LEFT JOIN users ou ON ou.id = c.opened_by
           LEFT JOIN users cu ON cu.id = c.counted_by
          WHERE ${histWhere}
          ORDER BY c.business_date DESC, b.name, c.counter_no, c.created_at DESC
          LIMIT ${HIST_LIMIT + 1}`,
        histVals,
      );
      counterHistoryTruncated = histRes.rows.length > HIST_LIMIT;
      const histRows = histRes.rows.slice(0, HIST_LIMIT);
      // (Owner Dec 30, 2026) Session windows of the day: when a
      // counter closed and reopened, sales / money / movements
      // split by their own timestamps (see retail-counter-
      // history.ts) — no bill counted twice, none vanished.
      const histWindows: CounterSessionWindow[] = histRows.map((r) => ({
        id: r.id as string,
        branch_id: (r.branch_id as string | null) ?? null,
        counter_no: num(r.counter_no),
        business_date: String(r.business_date).slice(0, 10),
        origin: (r.origin as string | null) ?? "live",
        opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
        closed_at: r.closed_at ? new Date(r.closed_at as string).toISOString() : null,
        created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
      }));

      // (Mix audit Dec 17, B3+B4) Sale buckets and drawer money
      // come from the SAME aggregations as the drawer
      // (summarizeDayClose + attributeDrawerEntry), not parallel
      // SQL: partial/split/JazzCash/bank legs, refund direction,
      // role-range guard, legacy single-session attribution and
      // null-actor entries all tie with My Today / Shift Close.
      // Void rows included (mix3 A): summarizeDayClose excludes
      // them from bills/net sales, and a cross-day/counter void
      // keeps its counted cash in the sale-day bucket via
      // void_refund_elsewhere_paisa — completed-only hid that cash.
      const histSalesParams: unknown[] = [chRange.from, chRange.to];
      const histSalesBranch =
        scope.branchId !== null
          ? ` AND s.branch_id = $${histSalesParams.push(scope.branchId)}`
          : "";
      const histSalesRes = await client.query(
        `SELECT s.branch_id, s.counter_no, s.cashier_user_id,
                u.full_name AS cashier_name, s.status, s.payment_method, s.payment_status,
                s.split_legs, s.subtotal_paisa, s.discount_paisa,
                s.total_paisa, s.amount_received_paisa, s.returned_paisa,
                s.returned_refund_paisa, s.returned_credit_paisa,
                s.returned_gross_paisa, s.returned_discount_paisa,
                s.return_offset_paisa, s.invoice_series, s.created_at,
                ${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa,
                ${voidRefundElsewhereSql(shift)},
                ${shiftDateSql("s.created_at", shift)}::text AS business_date
           FROM retail_sales s
           LEFT JOIN users u ON u.id = s.cashier_user_id
          WHERE s.status IN ('completed', 'void')
            AND ${shiftDateSql("s.created_at", shift)} >= $1::date
            AND ${shiftDateSql("s.created_at", shift)} <= $2::date${histSalesBranch}`,
        histSalesParams,
      );
      const saleBuckets = counterHistorySaleBuckets(
        histSalesRes.rows.map((r) => ({
          branch_id: (r.branch_id as string | null) ?? null,
          counter_no: num(r.counter_no),
          business_date: String(r.business_date).slice(0, 10),
          cashier_user_id: r.cashier_user_id as string,
          cashier_name: (r.cashier_name as string | null) ?? null,
          status: r.status as string,
          payment_method: r.payment_method as string,
          payment_status: (r.payment_status as string | null) ?? null,
          split_legs: splitLegsFromStored(r.split_legs),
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
          invoice_series: (r.invoice_series as string | null) ?? "live",
          created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
          returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa),
        void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
        })),
        histWindows,
      );
      const histAttr = await fetchDrawerAttribution(
        client,
        chRange.from,
        chRange.to,
        scope.branchId,
      );
      const moneyBuckets = counterHistoryMoneyBySession(
        histAttr.entries,
        histAttr.sessions,
        histAttr.actorSaleCounters,
        histRows.map((r) => ({
          branch_id: (r.branch_id as string | null) ?? null,
          counter_no: num(r.counter_no),
          business_date: String(r.business_date).slice(0, 10),
        })),
        histWindows,
      );
      // (Owner Dec 30, 2026) Movements bucketed in JS like
      // sales/money (window split + one target row per day) —
      // the old per-row SQL lateral handed the same day totals
      // to every session row of the day.
      const histMovRes = await client.query(
        `SELECT branch_id, counter_no, kind, amount_paisa, payment_method, created_at,
                ${businessShiftDateSql("business_date", "created_at", shift)}::text AS business_date
           FROM retail_cash_movements
          WHERE source_cash_count_id IS NULL
            AND ${businessShiftDateSql("business_date", "created_at", shift)} >= $1::date
            AND ${businessShiftDateSql("business_date", "created_at", shift)} <= $2::date
            ${scope.branchId !== null ? `AND branch_id = $3` : ""}`,
        scope.branchId !== null
          ? [chRange.from, chRange.to, scope.branchId]
          : [chRange.from, chRange.to],
      );
      const movementBucketsAll = counterHistoryMovementBuckets(
        histMovRes.rows.map((r) => ({
          branch_id: (r.branch_id as string | null) ?? null,
          counter_no: num(r.counter_no),
          business_date: String(r.business_date).slice(0, 10),
          kind: r.kind as string,
          amount_paisa: num(r.amount_paisa),
          payment_method: (r.payment_method as string | null) ?? null,
          created_at: r.created_at ? new Date(r.created_at as string).toISOString() : null,
        })),
        histWindows,
      );
      const emptySaleBucket = {
        bills: 0, net_sales_paisa: 0, cash_sales_paisa: 0,
        card_sales_paisa: 0, credit_sales_paisa: 0,
        jazzcash_sales_paisa: 0, easypaisa_sales_paisa: 0,
        bank_transfer_sales_paisa: 0, cash_on_delivery_sales_paisa: 0,
      };
      const emptyMoneyBucket = {
        expenses_paisa: 0, supplier_payments_paisa: 0,
        customer_receipts_paisa: 0, manual_return_refunds_paisa: 0,
      };
      const emptyMovementBucket: CounterHistoryMovementBucket = {
        receiving_paisa: 0, head_office_out_paisa: 0,
        safe_drops_paisa: 0, bank_deposits_paisa: 0,
      };
      const mappedHistory: CounterSessionHistoryRow[] = histRows.map((r) => {
        const businessDate = String(r.business_date).slice(0, 10);
        // Session origin (owner Dec 24, migration 261): sales
        // split by invoice series — exact. (Owner Dec 30,
        // 2026) With two sessions in a day the buckets split
        // by window (`session:<id>`); money/movement day
        // buckets land on ONE target row per day below
        // (moneyTargetRowIds — this server's runtime origin),
        // never on both rows and never on a phantom row.
        const rowOrigin = (r.origin as string | null) === "offline" ? "offline" : "live";
        const key = counterSessionKey(
          (r.branch_id as string | null) ?? null,
          num(r.counter_no),
          businessDate,
          rowOrigin,
        );
        const sales =
          saleBuckets.get(`session:${r.id as string}`) ??
          saleBuckets.get(key) ??
          emptySaleBucket;
        const money =
          moneyBuckets.get(`session:${r.id as string}`) ?? emptyMoneyBucket;
        const mv =
          movementBucketsAll.get(`session:${r.id as string}`) ?? emptyMovementBucket;
        const base = {
        id: r.id as string,
        branch_id: (r.branch_id as string | null) ?? null,
        branch_name: (r.branch_name as string | null) ?? null,
        counter_no: num(r.counter_no),
        business_date: businessDate,
        origin: rowOrigin as "live" | "offline",
        status: (r.counted_cash_paisa === null ? "open" : "closed") as "open" | "closed",
        auto_closed: r.auto_closed === true,
        opened_by_name: (r.opened_by_name as string | null) ?? null,
        opened_by_username: (r.opened_by_username as string | null) ?? null,
        counted_by_name: (r.counted_by_name as string | null) ?? null,
        opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
        closed_at: r.closed_at ? new Date(r.closed_at as string).toISOString() : null,
        opening_float_paisa: num(r.float_paisa),
        bills: sales.bills,
        net_sales_paisa: sales.net_sales_paisa,
        cash_sales_paisa: sales.cash_sales_paisa,
        card_sales_paisa: sales.card_sales_paisa,
        credit_sales_paisa: sales.credit_sales_paisa,
        jazzcash_sales_paisa: sales.jazzcash_sales_paisa,
        easypaisa_sales_paisa: sales.easypaisa_sales_paisa,
        bank_transfer_sales_paisa: sales.bank_transfer_sales_paisa,
        cash_on_delivery_sales_paisa: sales.cash_on_delivery_sales_paisa,
        expected_cash_paisa: r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
        counted_cash_paisa: r.counted_cash_paisa === null ? null : num(r.counted_cash_paisa),
        variance_paisa: r.variance_paisa === null ? null : num(r.variance_paisa),
        deposit_paisa: num(r.deposit_paisa ?? 0),
        next_float_paisa: r.next_float_paisa === null ? null : num(r.next_float_paisa),
        expenses_paisa: money.expenses_paisa,
        supplier_payments_paisa: money.supplier_payments_paisa,
        customer_receipts_paisa: money.customer_receipts_paisa,
        receiving_paisa: mv.receiving_paisa,
        head_office_out_paisa: mv.head_office_out_paisa,
        manual_return_refunds_paisa: money.manual_return_refunds_paisa,
        safe_drops_paisa: mv.safe_drops_paisa,
        bank_deposits_paisa: mv.bank_deposits_paisa,
        };
        return { ...base, drawer_expected_paisa: sessionDrawerExpectedPaisa(base) };
      });
      // (Owner Dec 30, 2026) Day-level money/movement buckets
      // land on the ONE target row of each (branch, counter,
      // date) — this server's runtime-origin session — then the
      // drawer figure is recomputed from the full record.
      const runtimeOrigin = cashCountOriginForRuntime();
      const moneyTargets = moneyTargetRowIds(mappedHistory, runtimeOrigin);
      const counterHistory: CounterSessionHistoryRow[] =
        dedupeCounterHistoryRows(mappedHistory).map((row) => {
          if (!moneyTargets.has(row.id)) return row;
          const plainKey = counterSessionKey(row.branch_id, row.counter_no, row.business_date);
          const dayMoney = moneyBuckets.get(plainKey) ?? emptyMoneyBucket;
          const dayMv = movementBucketsAll.get(plainKey) ?? emptyMovementBucket;
          if (
            dayMoney === emptyMoneyBucket && dayMv === emptyMovementBucket &&
            !moneyBuckets.has(plainKey) && !movementBucketsAll.has(plainKey)
          ) {
            return row;
          }
          const merged = {
            ...row,
            expenses_paisa: row.expenses_paisa + dayMoney.expenses_paisa,
            supplier_payments_paisa: row.supplier_payments_paisa + dayMoney.supplier_payments_paisa,
            customer_receipts_paisa: row.customer_receipts_paisa + dayMoney.customer_receipts_paisa,
            manual_return_refunds_paisa: row.manual_return_refunds_paisa + dayMoney.manual_return_refunds_paisa,
            receiving_paisa: row.receiving_paisa + dayMv.receiving_paisa,
            head_office_out_paisa: row.head_office_out_paisa + dayMv.head_office_out_paisa,
            safe_drops_paisa: row.safe_drops_paisa + dayMv.safe_drops_paisa,
            bank_deposits_paisa: row.bank_deposits_paisa + dayMv.bank_deposits_paisa,
          };
          return { ...merged, drawer_expected_paisa: sessionDrawerExpectedPaisa(merged) };
        });

      // (Mix3 B) Tills with sales/money but no session row that
      // day get a synthesized row, else their hisaab vanishes from
      // Counter History totals while Day Close carries it.
      // Synthesized money rows take this server's runtime origin
      // (owner Dec 30, 2026 — no phantom LIVE session on MAIN).
      const movementBuckets = new Map<string, CounterHistoryMovementBucket>(
        [...movementBucketsAll].filter(([key]) => !key.startsWith("session:")),
      );
      const ownKeyOnly = <T,>(map: Map<string, T>): Map<string, T> =>
        ownTillCounterNo === null
          ? map
          : new Map(
              [...map].filter(
                ([key]) => Number(key.split("::")[1]) === ownTillCounterNo,
              ),
            );
      counterHistoryFull = synthesizeMissingSessionRows(
        counterHistory,
        ownKeyOnly(saleBuckets),
        ownKeyOnly(moneyBuckets),
        ownKeyOnly(movementBuckets),
        new Map(meta.branches.map((b) => [b.id, b.name])),
        runtimeOrigin,
      );

      // (Mix audit Dec 17, B10) Current session state, separate
      // from the filtered range: today's sessions in branch scope
      // (whoever opened them) decide Session ON/OFF + Open button.
      const currentVals: unknown[] = [date];
      let currentWhere = "c.business_date = $1::date";
      if (scope.branchId !== null) {
        currentVals.push(scope.branchId);
        currentWhere += ` AND c.branch_id = $${currentVals.length}`;
      }
      const currentRes = await client.query(
        `SELECT c.id, c.branch_id, b.name AS branch_name, c.counter_no,
                c.origin,
                c.business_date::text AS business_date,
                c.float_paisa, c.counted_cash_paisa, c.expected_cash_paisa,
                c.variance_paisa, c.deposit_paisa, c.next_float_paisa,
                c.opened_at, c.closed_at, c.auto_closed,
                ou.full_name AS opened_by_name, ou.email AS opened_by_username,
                cu.full_name AS counted_by_name
           FROM retail_cash_counts c
           LEFT JOIN branches b ON b.id = c.branch_id
           LEFT JOIN users ou ON ou.id = c.opened_by
           LEFT JOIN users cu ON cu.id = c.counted_by
          WHERE ${currentWhere}
          ORDER BY c.created_at DESC`,
        currentVals,
      );
      // (Owner Dec 29, 2026) Current state is ONE row per
      // (date, counter, origin) — the canonical row (a real
      // open session beats a stray counted row on another
      // branch bucket), so MAIN's Sessions state for a counter
      // is always the state the counter itself sees.
      currentSessions = canonicalCurrentSessionRows(currentRes.rows).map((r) => {
        const base = {
          id: r.id as string,
          branch_id: (r.branch_id as string | null) ?? null,
          branch_name: (r.branch_name as string | null) ?? null,
          counter_no: num(r.counter_no),
          business_date: String(r.business_date).slice(0, 10),
          origin: ((r.origin as string | null) === "offline" ? "offline" : "live") as "live" | "offline",
          status: (r.counted_cash_paisa === null ? "open" : "closed") as "open" | "closed",
        auto_closed: r.auto_closed === true,
          opened_by_name: (r.opened_by_name as string | null) ?? null,
          opened_by_username: (r.opened_by_username as string | null) ?? null,
          counted_by_name: (r.counted_by_name as string | null) ?? null,
          opened_at: r.opened_at ? new Date(r.opened_at as string).toISOString() : null,
          closed_at: r.closed_at ? new Date(r.closed_at as string).toISOString() : null,
          opening_float_paisa: num(r.float_paisa),
          bills: 0, net_sales_paisa: 0, cash_sales_paisa: 0,
          card_sales_paisa: 0, credit_sales_paisa: 0,
          jazzcash_sales_paisa: 0, easypaisa_sales_paisa: 0,
          bank_transfer_sales_paisa: 0, cash_on_delivery_sales_paisa: 0,
          expected_cash_paisa: r.expected_cash_paisa === null ? null : num(r.expected_cash_paisa),
          counted_cash_paisa: r.counted_cash_paisa === null ? null : num(r.counted_cash_paisa),
          variance_paisa: r.variance_paisa === null ? null : num(r.variance_paisa),
          deposit_paisa: num(r.deposit_paisa ?? 0),
          next_float_paisa: r.next_float_paisa === null ? null : num(r.next_float_paisa),
          expenses_paisa: 0, supplier_payments_paisa: 0,
          customer_receipts_paisa: 0, receiving_paisa: 0,
          head_office_out_paisa: 0, manual_return_refunds_paisa: 0,
          safe_drops_paisa: 0, bank_deposits_paisa: 0,
        };
        return { ...base, drawer_expected_paisa: sessionDrawerExpectedPaisa(base) };
      });
    }

    // Selected date-range figures (owner Dec 17): same definitions
    // as today.* — completed sales, profit estimate at current
    // cost, cash expense/receiving/supplier/customer in range.
    const selParams: unknown[] = [selRange.from, selRange.to];
    const selScopeSql = scopeWhere(selParams);
    const selSalesRes = await client.query(
      `SELECT s.branch_id, b.name AS branch_name, s.counter_no,
              s.cashier_user_id, u.full_name AS cashier_name, s.status,
              s.payment_method, s.split_legs, s.subtotal_paisa,
              s.discount_paisa, s.total_paisa, s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa,
              s.returned_credit_paisa, s.returned_gross_paisa,
              s.returned_discount_paisa, s.return_offset_paisa,
              ${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa
         FROM retail_sales s
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE ${shiftDateSql("s.created_at", shift)} >= $1::date
          AND ${shiftDateSql("s.created_at", shift)} <= $2::date${selScopeSql}`,
      selParams,
    );
    const selRows: RetailReportSaleRow[] = selSalesRes.rows.map((r) => ({
      counter_no: num(r.counter_no),
      cashier_user_id: r.cashier_user_id as string,
      cashier_name: (r.cashier_name as string | null) ?? null,
      status: r.status as string,
      payment_method: r.payment_method as string,
      split_legs: splitLegsFromStored(r.split_legs),
      subtotal_paisa: num(r.subtotal_paisa),
      discount_paisa: num(r.discount_paisa),
      total_paisa: num(r.total_paisa),
      amount_received_paisa: num(r.amount_received_paisa),
      returned_paisa: num(r.returned_paisa),
      returned_refund_paisa: num(r.returned_refund_paisa),
      returned_refund_elsewhere_paisa: num(r.returned_refund_elsewhere_paisa ?? 0),
      void_refund_elsewhere_paisa: num(r.void_refund_elsewhere_paisa ?? 0),
      returned_credit_paisa: num(r.returned_credit_paisa),
      returned_gross_paisa: num(r.returned_gross_paisa),
      returned_discount_paisa: num(r.returned_discount_paisa),
      return_offset_paisa: num(r.return_offset_paisa),
      branch_id: r.branch_id as string,
      branch_name: (r.branch_name as string | null) ?? null,
      sale_date: selRange.from,
    }));
    const selTotals = summarizeRetailSales(
      selRows,
      "branch",
      await manualFor(selRange.from, selRange.to),
    ).totals;
    const selItemsParams: unknown[] = [selRange.from, selRange.to];
    const selItemsRes = await client.query(
      `SELECT i.base_qty, p.cost_paisa
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
         JOIN products p ON p.id = i.product_id
        WHERE s.status = 'completed'
          AND ${shiftDateSql("s.created_at", shift)} >= $1::date
          AND ${shiftDateSql("s.created_at", shift)} <= $2::date${scopeWhere(selItemsParams)}`,
      selItemsParams,
    );
    const selItems = selItemsRes.rows.map((r) => ({ base_qty: num(r.base_qty), cost_paisa: num(r.cost_paisa) }));
    const selMoneyParams: unknown[] = [selRange.from, selRange.to];
    const selBranch = scope.branchId !== null ? ` AND branch_id = $${selMoneyParams.push(scope.branchId)}` : "";
    const selCounter = ownTillCounterNo !== null
      ? ` AND counter_no = $${selMoneyParams.push(ownTillCounterNo)}`
      : "";
    const selOwnMoney = await ownTillMoney(selRange.from, selRange.to);
    const selExpRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa),0) AS total FROM expenses
        WHERE expense_date >= $1::date AND expense_date <= $2::date
          AND status='active' AND paid_from='cash' AND source_cash_count_id IS NULL${selBranch}`,
      selMoneyParams.slice(0, scope.branchId !== null ? 3 : 2),
    );
    const selAllExpRes = await client.query(
      `SELECT COALESCE(SUM(amount_paisa),0) AS total FROM expenses
        WHERE expense_date >= $1::date AND expense_date <= $2::date AND status='active'${selBranch}`,
      selMoneyParams.slice(0, scope.branchId !== null ? 3 : 2),
    );
    const selMovRes = await client.query(
      `SELECT kind, COALESCE(SUM(amount_paisa),0) AS total FROM retail_cash_movements
        WHERE ${businessShiftDateSql("business_date", "created_at", shift)} >= $1::date
          AND ${businessShiftDateSql("business_date", "created_at", shift)} <= $2::date
          AND payment_method='cash'${selBranch}${selCounter} GROUP BY kind`,
      selMoneyParams,
    );
    const selMov = Object.fromEntries(selMovRes.rows.map((r) => [r.kind as string, num(r.total)]));
    const selSupRes = await client.query(
      `SELECT COALESCE(SUM(-amount_paisa),0) AS total FROM supplier_transactions
        WHERE kind='payment' AND payment_method='cash'
          AND ${shiftDateSql("created_at", shift)} >= $1::date
          AND ${shiftDateSql("created_at", shift)} <= $2::date${selBranch}`,
      selMoneyParams.slice(0, scope.branchId !== null ? 3 : 2),
    );
    const selCustRes = await client.query(
      `SELECT COALESCE(SUM(-amount_paisa),0) AS total FROM credit_transactions
        WHERE kind='payment' AND payment_method='cash'
          AND ${shiftDateSql("created_at", shift)} >= $1::date
          AND ${shiftDateSql("created_at", shift)} <= $2::date${selBranch}`,
      selMoneyParams.slice(0, scope.branchId !== null ? 3 : 2),
    );
    const selected = {
      from: selRange.from,
      to: selRange.to,
      bills: selTotals.bills,
      gross_sales_paisa: selTotals.gross_sales_paisa,
      returns_paisa: selTotals.returns_paisa,
      net_sales_paisa: selTotals.net_sales_paisa,
      discount_paisa: selTotals.discount_paisa,
      total_paisa: selTotals.total_paisa,
      cash_paisa: selTotals.cash_paisa,
      card_paisa: selTotals.card_paisa,
      credit_paisa: selTotals.credit_paisa,
      split_paisa: selTotals.split_paisa,
      profit_estimate_paisa: canSeeProfit ? grossProfitEstimatePaisa(selTotals.total_paisa, selItems) : null,
      items_sold: selItems.reduce((sum, i) => sum + i.base_qty, 0),
      cash_expenses_paisa:
        selOwnMoney?.expenses_paisa ?? num(selExpRes.rows[0]?.total),
      total_expenses_paisa:
        selOwnMoney?.expenses_paisa ?? num(selAllExpRes.rows[0]?.total),
      receiving_paisa: selMov["receiving"] ?? 0,
      head_office_out_paisa: selMov["owner_cash_out"] ?? 0,
      supplier_payments_paisa:
        selOwnMoney?.supplier_payments_paisa ?? num(selSupRes.rows[0]?.total),
      customer_receipts_paisa:
        selOwnMoney?.customer_receipts_paisa ?? num(selCustRes.rows[0]?.total),
    };

    const tillRows = await client.query(
      `SELECT u.branch_id, b.name AS branch_name, u.till_counter_no,
              u.full_name, u.email, u.staff_code
         FROM users u LEFT JOIN branches b ON b.id = u.branch_id
        WHERE u.tenant_id = $1 AND u.till_counter_no IS NOT NULL
          AND NOT (u.email LIKE 'deleted-%')
        ORDER BY u.till_counter_no`,
      [session.tenantId],
    );
    const tills = tillRows.rows
      .map((r) => ({
        branch_id: (r.branch_id as string | null) ?? scope.branchId,
        branch_name:
          (r.branch_name as string | null) ??
          meta.branches.find((b) => b.id === scope.branchId)?.name ??
          null,
        counter_no: num(r.till_counter_no),
        user_name: (r.full_name as string | null) ?? null,
        username: (r.email as string | null) ?? null,
        staff_code: (r.staff_code as string | null) ?? null,
      }))
      .filter(
        (t) =>
          scope.branchId === null ||
          t.branch_id === null ||
          t.branch_id === scope.branchId,
      );
    // (Mix3 B) See profit tick: a ticked counter gets sales /
    // drawer figures, never profit or cost-value figures.
    if (!canSeeProfit) {
      for (const pt of dailySeries) (pt as { profit_paisa: number | null }).profit_paisa = null;
      for (const per of Object.values(businessPeriods)) (per as { profit_paisa: number | null }).profit_paisa = null;
    }
    const viewerTillCounterNo =
      ownTillCounterNo ??
      (await ensureTillCounterNo(client, session.tenantId, session.userId));
    return {
      date,
      selected,
      counter_history_range: chRange,
      till_counter_no: viewerTillCounterNo,
      branches: meta.branches,
      counter_history: {
        // Purani unclosed rows ON nahi, Closed (owner Dec 17):
        // ON sirf aaj ki latest khuli session, card aur table dono.
        sessions: normalizeSessionStatuses(counterHistoryFull, date, currentSessions),
        counters: summarizeCounterHistory(counterHistoryFull, tills, date, currentSessions),
        truncated: counterHistoryTruncated,
        limit: HIST_LIMIT,
      },
      branch_filter: scope.branchId ?? "all",
      scope: {
        role: (role ?? "").toLowerCase(),
        branch_id: scope.branchId,
        cashier_user_id: scope.cashierUserId,
        cashier_scoped: scope.cashierScoped,
        branch_locked: scope.branchLocked,
      },
      business: {
        periods: businessPeriods,
        today: {
          sales_paisa: totals.total_paisa,
          profit_paisa: canSeeProfit ? grossProfitEstimate : null,
          items_sold: itemsSoldToday,
          bills: totals.bills,
        },
        balances: {
          customers_to_get_paisa: customersToGet,
          suppliers_to_give_paisa: suppliersToGive,
          total_expense_paisa: totalExpenseAllTimePaisa,
          stock_value_paisa: canSeeProfit ? stock.stock_value_paisa : null,
        },
        stock: {
          value_with_profit_paisa: canSeeProfit ? stockValues.value_with_profit_paisa : null,
          wholesale_profit_paisa: canSeeProfit ? stockValues.wholesale_profit_paisa : null,
          profit_after_sale_paisa: canSeeProfit ? stockValues.profit_after_sale_paisa : null,
          profit_after_sale_wholesale_paisa: canSeeProfit
            ? stockValues.profit_after_sale_wholesale_paisa
            : null,
        },
      },
      today: {
        sales_count: totals.bills,
        // Gross Sales (before discount) − Discount = Net Sales
        // (Dec 31 owner-ordered label; ties with Day Close /
        // Sales report / Per-Cashier "Sales before discount").
        gross_sales_paisa: totals.gross_sales_paisa,
        returns_paisa: totals.returns_paisa,
        net_sales_paisa: totals.net_sales_paisa,
        gross_paisa: totals.gross_paisa,
        discount_paisa: totals.discount_paisa,
        total_paisa: totals.total_paisa,
        cash_paisa: totals.cash_paisa,
        cash_expenses_paisa: todayCashExpensesPaisa,
        receiving_paisa: todayReceivingPaisa,
        owner_cash_out_paisa: todayOwnerCashOutPaisa,
        expected_cash_paisa:
          totals.cash_paisa - todayCashExpensesPaisa + todayReceivingPaisa - todayOwnerCashOutPaisa
            + todayCustomerCashPaisa - todaySupplierCashPaisa,
        card_paisa: totals.card_paisa,
        credit_paisa: totals.credit_paisa,
        split_paisa: totals.split_paisa,
      },
      gross_profit_estimate_paisa: canSeeProfit ? grossProfitEstimate : null,
      stock,
      stock_by_branch: stockByBranch,
      credit: {
        total_outstanding_paisa: totalOutstanding,
        customers_over_limit: customersOverLimit,
        customers_with_balance: customersWithBalance,
      },
      credit_by_branch: creditByBranch,
      credit_unallocated_paisa: creditByBranchAll.unallocated_paisa,
      xona: {
        month: monthPrefix,
        total_sale_paisa: monthTotal.sales_paisa,
        total_profit_estimate_paisa: canSeeProfit ? monthTotal.profit_paisa : null,
        pending_payment_paisa: totalOutstanding,
        total_expense_paisa: totalExpensePaisa,
        monthly: {
          total_sale_paisa: monthTotal.sales_paisa,
          bills: monthTotal.bills,
          prev_month_sale_paisa: prevMonthTotal.sales_paisa,
          change_pct:
            prevMonthTotal.sales_paisa === 0
              ? null
              : Math.round(
                  ((monthTotal.sales_paisa - prevMonthTotal.sales_paisa) /
                    prevMonthTotal.sales_paisa) *
                    1000,
                ) / 10,
          avg_daily_paisa: Math.round(monthTotal.sales_paisa / monthDays),
        },
        daily: dailySeries.slice(-30),
        monthly_weeks: groupXonaWeeks(
          dailySeries.filter((p) => p.date.startsWith(monthPrefix)),
        ),
        top_products: topXonaProducts(rangeItems, thirtyDaysAgo, 5),
      },
      recent_sales: recentSales,
      sales_by_branch: stripGroup(byBranch),
      sales_by_counter: stripGroup(byCounter),
    };
  });

  return NextResponse.json(data);
}
