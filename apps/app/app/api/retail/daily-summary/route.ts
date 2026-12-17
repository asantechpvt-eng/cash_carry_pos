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
import { fetchMyPermissions, requirePermission } from "@/lib/retail-permissions";
import {
  grossProfitEstimatePaisa,
  summarizeRetailSales,
  type RetailReportSaleRow,
} from "@/lib/retail-dashboard";
import { fetchStockSummary } from "@/lib/retail-stock-store";
import { fetchTenantName } from "@/lib/retail-report-route";
import { waNumber } from "@/lib/retail-whatsapp";
import {
  businessShiftDateSql,
  currentShiftDate,
  shiftDateSql,
} from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { resolveBranchStockScope } from "@/lib/branch-stock";
import {
  fetchDrawerAttribution,
  manualReturnRows,
  returnedRefundElsewhereExprSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";

// GET /api/retail/daily-summary — the figures behind the owner's
// one-tap WhatsApp daily summary (T9 advanced, 3.5). Owner /
// supervisor only, gated on retail_counter (dashboard family).
//
// Every figure is the dashboard's own, computed the dashboard's
// way, so the WhatsApp message can never disagree with the
// screen it was tapped from:
//   sales/profit/cash/bills  today's retail_sales aggregated by
//     lib/retail-dashboard (the day-close figures); profit is
//     the ESTIMATE (sales − lines at current product cost).
//   low_stock/expiring       fetchStock's flags (same rows).
//   khata_outstanding        SUM(credit_transactions.amount_paisa)
//     — the credit ledger IS the balance (039).
//   owner_whatsapp           the tenant OWNER user's phone
//     (users.phone — the existing home for the number; there is
//     no tenant_settings column for it), wa.me-normalised, or
//     null when unset — the button then hides. One-tap only:
//     nothing here sends anything.
const ROLES = ["owner", "supervisor", "cashier", "accountant"] as const;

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
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;
  // (Mix3 B) Branch lock like the dashboard: bound staff get
  // their own branch's summary, never the chain's.
  const branchParam = new URL(req.url).searchParams.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    parsedBranch.branchId !== null &&
    !meta.branches.some((b) => b.id === parsedBranch.branchId)
  ) {
    return badRequest("Unknown branch");
  }
  const scoped = resolveReportScope({
    role: await sessionRole(session),
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: parsedBranch.branchId,
    requestedAll: branchParam === "all",
    permissions: await fetchMyPermissions(session),
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const scope = scoped.scope;
  const canSeeProfit = (await fetchMyPermissions(session)).includes("profit_view");

  const data = await withTenant(session.tenantId, async (client) => {
    const shift = await fetchShiftSettings(client);
    const date = currentShiftDate(new Date(), shift);
    const saleVals: unknown[] = [date];
    const branchSql = scope.branchId !== null
      ? ` AND s.branch_id = $${saleVals.push(scope.branchId)}`
      : "";
    const cashierSql = scope.cashierUserId !== null
      ? ` AND s.cashier_user_id = $${saleVals.push(scope.cashierUserId)}`
      : "";
    const salesRes = await client.query(
      `SELECT s.counter_no, s.cashier_user_id, s.status,
              s.payment_method, s.split_legs, s.subtotal_paisa, s.discount_paisa,
              s.total_paisa, s.amount_received_paisa,
              s.returned_paisa, s.returned_refund_paisa, s.returned_credit_paisa,
              s.returned_gross_paisa, s.returned_discount_paisa, s.return_offset_paisa,
              ${returnedRefundElsewhereExprSql(shift)} AS returned_refund_elsewhere_paisa,
              ${voidRefundElsewhereSql(shift)},
              s.branch_id
         FROM retail_sales s
        WHERE ${shiftDateSql("s.created_at", shift)} = $1::date${branchSql}${cashierSql}
        ORDER BY s.created_at ASC, s.id ASC`,
      saleVals,
    );
    const rows: RetailReportSaleRow[] = salesRes.rows.map((r) => ({
      counter_no: num(r.counter_no),
      cashier_user_id: r.cashier_user_id as string,
      cashier_name: null,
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
      branch_name: null,
      sale_date: date,
    }));
    const attr = await fetchDrawerAttribution(client, date, date, scope.branchId);
    const manual = manualReturnRows(attr).filter(
      (mr) => scope.cashierUserId === null || mr.cashier_user_id === scope.cashierUserId,
    );
    const totals = summarizeRetailSales(rows, "branch", manual).totals;

    const itemsRes = await client.query(
      `SELECT i.base_qty, p.cost_paisa
         FROM retail_sale_items i
         JOIN retail_sales s ON s.id = i.sale_id
         JOIN products p ON p.id = i.product_id
        WHERE s.status = 'completed'
          AND ${shiftDateSql("s.created_at", shift)} = $1::date${branchSql}${cashierSql}`,
      saleVals,
    );
    const profit = grossProfitEstimatePaisa(
      totals.total_paisa,
      itemsRes.rows.map((r) => ({
        base_qty: num(r.base_qty),
        cost_paisa: num(r.cost_paisa),
      })),
    );

    const stockScope = scope.branchId
      ? await resolveBranchStockScope(client, session.tenantId, scope.branchId)
      : null;
    const stockSummary = await fetchStockSummary(client, undefined, undefined, stockScope);
    const khataRes = await client.query(
      `SELECT COALESCE(SUM(t.amount_paisa), 0) AS total
         FROM credit_transactions t
         LEFT JOIN retail_sales s ON s.id = t.sale_id
        WHERE ($1::uuid IS NULL OR COALESCE(s.branch_id, t.branch_id) = $1)`,
      [scope.branchId],
    );
    const ownerRes = await client.query<{ phone: string | null }>(
      `SELECT u.phone
         FROM users u
         JOIN roles r ON r.id = u.role_id AND r.name = 'owner'
        WHERE u.is_active = true
        ORDER BY u.created_at ASC
        LIMIT 1`,
    );
    const ownerPhone = ownerRes.rows[0]?.phone ?? null;
    const ownerWhatsapp = ownerPhone ? waNumber(ownerPhone) : "";
    const businessName = await fetchTenantName(client, session.tenantId);

    return {
      date,
      business_name: businessName,
      sales_paisa: totals.net_sales_paisa,
      gross_sales_paisa: totals.gross_sales_paisa,
      returns_paisa: totals.returns_paisa,
      net_sales_paisa: totals.net_sales_paisa,
      profit_paisa: canSeeProfit ? profit : null,
      cash_paisa: totals.cash_paisa,
      bills: totals.bills,
      low_stock_count: stockSummary.low_stock_count,
      expiring_count: stockSummary.expiring_soon_count,
      khata_outstanding_paisa: num(khataRes.rows[0]?.total ?? 0),
      owner_whatsapp: ownerWhatsapp.length >= 10 ? ownerWhatsapp : null,
    };
  });

  return NextResponse.json(data);
}
