import { NextResponse } from "next/server";
import { splitLegsFromStored } from "@/lib/retail-split";
import { withTenant } from "@asantech/db";
import {
  forbidden,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requireAnyPermission, requirePermission } from "@/lib/retail-permissions";
import { fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import {
  buildXonaDailySeries,
  shiftDate,
  sumXonaMonth,
  summarizeRetailSales,
  todayItemsSold,
  topXonaProducts,
  xonaMonthBounds,
  type RetailReportSaleRow,
  type XonaDailyItemRow,
  type XonaDailySaleRow,
} from "@/lib/retail-dashboard";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchDrawerAttribution,
  manualReturnRows,
  returnedRefundElsewhereExprSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";
import { fetchMyPermissions } from "@/lib/retail-permissions";

// GET /api/retail/home-graphs — the light aggregate behind the
// Retail Home premium graphs (owner Dec 6 2026). Everything here
// derives from the SAME lib/retail-dashboard functions and the
// SAME Karachi day boundary as /api/retail/dashboard, over a
// narrow range (previous month's 1st .. today), so a Home figure
// can never disagree with the Retail Dashboard:
//   today.*      today's totals incl. every tender (Cash, Card,
//                Credit, JazzCash, Easypaisa, Bank Transfer, COD —
//                split legs are already attributed into the
//                methods; split_paisa is the split-bill total,
//                counted inside them, exactly as the dashboard's
//                "Split Today" card says).
//   yesterday.*  yesterday's point from the daily series.
//   daily        the last 14 days of the series (sales, profit
//                ESTIMATE, bills) — the trend chart.
//   top_products top 5 by revenue over the last 30 days.
//   month.*      this month vs last month (the dashboard's
//                change_pct rounding).
// Gates mirror the dashboard exactly (retail_counter feature,
// dashboard module, owner/supervisor — plus the D2 chain cashier
// scoped to their own branch + sales), so Home never shows a
// figure the role could not see on the Retail Dashboard. No
// branch param: Home is the chain view (scoped for cashiers).
const ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;
const CHAIN_ROLES = ["owner", "supervisor", "cashier"] as const;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}


export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "dashboard");
  if (moduleDenied) return moduleDenied;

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
    : await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;

  const data = await withTenant(session.tenantId, async (client) => {
    // (231, owner Dec 10) Today = current SHIFT date (07:00-03:00).
    const shift = await fetchShiftSettings(client);
    const date = currentShiftDate(new Date(), shift);
    // The scope predicate the sales queries share (same shape as
    // the dashboard's): a scoped (cashier) view filters to the
    // cashier's own branch AND their own sales.
    const scopeWhere = (values: unknown[], alias = "s"): string => {
      let sql = "";
      if (scope.branchId !== null) {
        values.push(scope.branchId);
        sql += ` AND ${alias}.branch_id = $${values.length}`;
      }
      if (scope.cashierUserId !== null) {
        values.push(scope.cashierUserId);
        sql += ` AND ${alias}.cashier_user_id = $${values.length}`;
      }
      return sql;
    };

    // Today's rows → the day-close totals incl. payment mix.
    const todayParams: unknown[] = [date];
    const salesRes = await client.query(
      `SELECT s.counter_no, s.cashier_user_id, u.full_name AS cashier_name,
              s.status, s.payment_method, s.split_legs,
              s.subtotal_paisa, s.discount_paisa, s.total_paisa,
              s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa, s.returned_credit_paisa,
              s.returned_gross_paisa, s.returned_discount_paisa, s.return_offset_paisa,
              ${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa,
              ${voidRefundElsewhereSql(shift)},
              s.branch_id, b.name AS branch_name
         FROM retail_sales s
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE ${shiftDateSql("s.created_at", shift)} = $1::date${scopeWhere(todayParams)}`,
      todayParams,
    );
    const rows: RetailReportSaleRow[] = salesRes.rows.map((r) => ({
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
      sale_date: date,
    }));
    const todayAttr = await fetchDrawerAttribution(client, date, date, scope.branchId);
    const todayManual = manualReturnRows(todayAttr).filter(
      (mr) => scope.cashierUserId === null || mr.cashier_user_id === scope.cashierUserId,
    );
    const totals = summarizeRetailSales(rows, "branch", todayManual).totals;

    // The narrow range: previous month's 1st (for the month
    // comparison) or 29 days back (for the 30-day top products),
    // whichever starts earlier — one row set feeds the daily
    // series, the month totals and the top products.
    const bounds = xonaMonthBounds(date);
    const thirtyDaysAgo = shiftDate(date, -29);
    const rangeStart =
      bounds.prevMonthStart < thirtyDaysAgo
        ? bounds.prevMonthStart
        : thirtyDaysAgo;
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
    const rangeAttr = await fetchDrawerAttribution(client, rangeStart, date, scope.branchId);
    const dailySeries = buildXonaDailySeries({
      sales: rangeSales,
      items: rangeItems,
      from: rangeStart,
      to: date,
      manualReturns: manualReturnRows(rangeAttr).filter(
        (mr) => scope.cashierUserId === null || mr.cashier_user_id === scope.cashierUserId,
      ),
    });
    if (!(await fetchMyPermissions(session)).includes("profit_view")) {
      for (const pt of dailySeries) (pt as { profit_paisa: number | null }).profit_paisa = null;
    }
    const monthPrefix = date.slice(0, 7);
    const monthTotal = sumXonaMonth(dailySeries, monthPrefix);
    const prevMonthTotal = sumXonaMonth(
      dailySeries,
      bounds.prevMonthStart.slice(0, 7),
    );
    const yesterday =
      dailySeries.find((p) => p.date === shiftDate(date, -1)) ?? null;

    return {
      date,
      today: {
        total_paisa: totals.net_sales_paisa,
        gross_sales_paisa: totals.gross_sales_paisa,
        returns_paisa: totals.returns_paisa,
        net_sales_paisa: totals.net_sales_paisa,
        bills: totals.bills,
        gross_paisa: totals.gross_paisa,
        discount_paisa: totals.discount_paisa,
        cash_paisa: totals.cash_paisa,
        card_paisa: totals.card_paisa,
        credit_paisa: totals.credit_paisa,
        jazzcash_paisa: totals.jazzcash_paisa,
        easypaisa_paisa: totals.easypaisa_paisa,
        bank_transfer_paisa: totals.bank_transfer_paisa,
        cash_on_delivery_paisa: totals.cash_on_delivery_paisa,
        split_paisa: totals.split_paisa,
        items_sold: todayItemsSold(rangeItems, date),
      },
      yesterday: {
        total_paisa: yesterday?.sales_paisa ?? 0,
        bills: yesterday?.bills ?? 0,
      },
      daily: dailySeries.slice(-14),
      top_products: topXonaProducts(rangeItems, thirtyDaysAgo, 5),
      month: {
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
      },
    };
  });

  return NextResponse.json(data);
}
