import { NextResponse } from "next/server";
import { splitLegsFromStored } from "@/lib/retail-split";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import {
  requireAnyPermission,
  requirePermission,
} from "@/lib/retail-permissions";
import { fetchDailyProductProfit } from "@/lib/retail-reports-c7-store";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  isRetailSalesGroupBy,
  summarizeRetailSales,
  type RetailReportSaleRow,
  type RetailSalesGroupBy,
} from "@/lib/retail-dashboard";
import {
  parseStoredSplitLegs,
  summarizeSplitLegs,
} from "@/lib/retail-split-legs";
import { currentShiftDate, shiftDateSql } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import {
  fetchDrawerAttribution,
  manualReturnRows,
  returnedRefundElsewhereExprSql,
  voidRefundElsewhereSql,
} from "@/lib/retail-drawer-attribution-store";

// GET /api/retail/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD&
//     groupBy=day|branch|counter|item&branch=<id|all>&department=<id|general|all>&
//     customer_id=<uuid>&product_id=<uuid>&supplier_id=<uuid>
// — the retail sales report (Retail POS C3). Owner/supervisor only,
// gated on retail_counter (035 business-type gate first).
//
// Nimbus-style filters (owner Dec 7, 2026): ?customer_id narrows
// to one customer's bills; ?product_id narrows to bills carrying
// that item; ?supplier_id narrows to bills carrying an item from
// that supplier. Report Type "Items" (groupBy=item) groups the
// range by product instead of by day — bills, qty, gross, discount
// and total per item. Item rows are gross SALES figures: returns
// are not netted per item here (use Product Profit (G) for
// return-netted item profit, or the Return Items report).
//
// Branch picker (Phase B/D2, spec §3.6): ?branch=<id> narrows the
// report to one branch; ?branch=all (the default) is the chain-
// consolidated view. Department filter (Phase B/D5): ?department=<id>
// narrows to sales that have at least one line carrying that
// department snapshot (D1); ?department=general narrows to sales
// with a line carrying NO department. The response carries the
// tenant's branches so the UI renders the picker only when the
// tenant has more than one branch. groupBy=counter groups by counter
// number within the (already branch-filtered) row set — for the exact
// per-counter view across branches, use the day-close API, whose
// counters are branch-qualified in D2.
//
// Figures come from lib/retail-dashboard summarizeRetailSales, which
// aggregates with lib/retail-day-close's summarizeDayClose — so for
// a single day this report matches the day-close API figure for
// figure, and every row carries bills / gross / discount / total /
// cash / card / credit (+ split and void figures). `totals` is the
// totals row for the whole range; the UI renders it as the table
// footer.
//
// Days are Asia/Karachi calendar days of retail_sales.created_at —
// the day-close expression — and from/to are inclusive.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}


function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requireAnyPermission(session, [
    "report:sales-by-day",
    ...(new URL(req.url).searchParams.get("groupBy") === "branch"
      ? ["report:store-sales-summary"]
      : []),
  ]);
  if (permDenied) return permDenied;
  // (Owner Dec 30, 2026) Optional Profit / Margin / Loss columns
  // on the by-day view: the figures ride along only when asked
  // for (?profit=1) AND the user may see profit at all — without
  // the profit_view tick the report is exactly as it was.
  const profitAllowed =
    new URL(req.url).searchParams.get("profit") === "1" &&
    (await requirePermission(session, "profit_view")) === null;

  const params = new URL(req.url).searchParams;
  const today = currentShiftDate();
  const from = params.get("from") ?? today;
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !isRealDate(from)) {
    return badRequest("from must be a valid date in YYYY-MM-DD format");
  }
  if (!DATE_RE.test(to) || !isRealDate(to)) {
    return badRequest("to must be a valid date in YYYY-MM-DD format");
  }
  if (from > to) return badRequest("from must be on or before to");
  const rangeDays =
    Math.round(
      (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
        86_400_000,
    ) + 1;
  if (rangeDays > MAX_RANGE_DAYS) {
    return badRequest(`Date range must be ${MAX_RANGE_DAYS} days or less`);
  }
  const groupByRaw = params.get("groupBy") ?? "day";
  // "item" is the Nimbus Report Type: Items — grouped by product,
  // aggregated straight from the sale lines (see below), never
  // through summarizeRetailSales (which groups whole bills).
  const isItemGroupBy = groupByRaw === "item";
  if (!isItemGroupBy && !isRetailSalesGroupBy(groupByRaw)) {
    return badRequest("groupBy must be day, branch, counter or item");
  }
  const groupBy: RetailSalesGroupBy = isItemGroupBy ? "day" : groupByRaw;
  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
const requestedBranchId = lockedBranchId(branchLock, branchParam);
  const deptParam = params.get("department");
  const requestedDeptId =
    deptParam === null || deptParam === "all" ? null : deptParam;
  // Nimbus filters (owner Dec 7, 2026): one customer, one item,
  // one supplier. Format-validated like product-profit does; an
  // unknown id simply matches nothing.
  const customerId = params.get("customer_id");
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customer_id must be a valid id");
  }
  const productId = params.get("product_id");
  if (productId !== null && !isUuid(productId)) {
    return badRequest("product_id must be a valid id");
  }
  const supplierId = params.get("supplier_id");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplier_id must be a valid id");
  }

  // The branch list first (validation + picker), so the report
  // query below never has to carry an error branch — a callback
  // returning a success/error union infers optional properties
  // and breaks the `in` narrowing (see the void route's Outcome
  // annotation for the same trap).
  const branches = await withTenant(session.tenantId, async (client) => {
    const branchesRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    const departmentsRes = await client.query<{ id: string }>(
      "SELECT id FROM departments WHERE is_active = true",
    );
    return {
      branches: branchesRes.rows,
      departmentIds: departmentsRes.rows.map((d) => d.id),
    };
  });
  if (
    requestedBranchId !== null &&
    !branches.branches.some((b) => b.id === requestedBranchId)
  ) {
    return badRequest("Unknown branch");
  }
  if (
    requestedDeptId !== null &&
    requestedDeptId !== "general" &&
    !branches.departmentIds.includes(requestedDeptId)
  ) {
    return badRequest("Unknown department");
  }

  const report = await withTenant(session.tenantId, async (client) => {
    const shift = await fetchShiftSettings(client);
    const values: unknown[] = [from, to];
    let branchSql = "";
    if (requestedBranchId !== null) {
      values.push(requestedBranchId);
      branchSql = ` AND s.branch_id = $${values.length}`;
    }
    let deptSql = "";
    if (requestedDeptId !== null) {
      if (requestedDeptId === "general") {
        deptSql = ` AND EXISTS (SELECT 1 FROM retail_sale_items i WHERE i.sale_id = s.id AND i.department_id IS NULL)`;
      } else {
        values.push(requestedDeptId);
        deptSql = ` AND EXISTS (SELECT 1 FROM retail_sale_items i WHERE i.sale_id = s.id AND i.department_id = $${values.length})`;
      }
    }
    // Nimbus filters (owner Dec 7, 2026): one customer (the bill's
    // customer), one item (a bill counts when any line carries it),
    // one supplier (a bill counts when any line's product came
    // from that supplier).
    let nimbusSql = "";
    if (customerId !== null) {
      values.push(customerId);
      nimbusSql += ` AND s.customer_id = $${values.length}`;
    }
    if (productId !== null) {
      values.push(productId);
      nimbusSql += ` AND EXISTS (SELECT 1 FROM retail_sale_items i WHERE i.sale_id = s.id AND i.product_id = $${values.length})`;
    }
    if (supplierId !== null) {
      values.push(supplierId);
      nimbusSql += ` AND EXISTS (SELECT 1 FROM retail_sale_items i JOIN products p ON p.id = i.product_id WHERE i.sale_id = s.id AND p.supplier_id = $${values.length})`;
    }

    // Report Type "Items": group the range by product, straight
    // from the sale lines. Gross = line total + line discount and
    // total = line total net of scheme discount — the same
    // convention the salesperson report uses, so gross − discount
    // = total on every row. Only completed sales; returns are not
    // netted per item here (see the header note).
    if (isItemGroupBy) {
      const itemValues: unknown[] = [from, to];
      let itemBranchSql = "";
      if (requestedBranchId !== null) {
        itemValues.push(requestedBranchId);
        itemBranchSql = ` AND s.branch_id = $${itemValues.length}`;
      }
      let itemDeptSql = "";
      if (requestedDeptId !== null) {
        if (requestedDeptId === "general") {
          itemDeptSql = ` AND i.department_id IS NULL`;
        } else {
          itemValues.push(requestedDeptId);
          itemDeptSql = ` AND i.department_id = $${itemValues.length}`;
        }
      }
      let itemNimbusSql = "";
      if (customerId !== null) {
        itemValues.push(customerId);
        itemNimbusSql += ` AND s.customer_id = $${itemValues.length}`;
      }
      if (productId !== null) {
        itemValues.push(productId);
        itemNimbusSql += ` AND i.product_id = $${itemValues.length}`;
      }
      if (supplierId !== null) {
        itemValues.push(supplierId);
        itemNimbusSql += ` AND p.supplier_id = $${itemValues.length}`;
      }
      const itemRes = await client.query(
        `SELECT i.product_id, p.name AS product_name, p.sku,
                COUNT(DISTINCT s.id) AS bills,
                COALESCE(SUM(i.base_qty), 0) AS qty,
                COALESCE(SUM(i.line_total_paisa + i.discount_paisa), 0) AS gross_paisa,
                COALESCE(SUM(i.discount_paisa + i.scheme_discount_paisa), 0) AS discount_paisa,
                COALESCE(SUM(i.line_total_paisa - i.scheme_discount_paisa), 0) AS total_paisa
           FROM retail_sale_items i
           JOIN retail_sales s ON s.id = i.sale_id
           JOIN products p ON p.id = i.product_id
          WHERE s.status = 'completed'
            AND ${shiftDateSql("s.created_at", shift)} >= $1::date
            AND ${shiftDateSql("s.created_at", shift)} <= $2::date${itemBranchSql}${itemDeptSql}${itemNimbusSql}
          GROUP BY i.product_id, p.name, p.sku
          ORDER BY total_paisa DESC, p.name ASC`,
        itemValues,
      );
      const itemRows = itemRes.rows.map((r) => ({
        key: r.product_id as string,
        product_id: r.product_id as string,
        product_name: r.product_name as string,
        sku: r.sku as string,
        bills: num(r.bills),
        qty: Number(r.qty),
        gross_paisa: num(r.gross_paisa),
        discount_paisa: num(r.discount_paisa),
        total_paisa: num(r.total_paisa),
      }));
      const itemTotals = {
        bills: itemRows.reduce((s, r) => s + r.bills, 0),
        qty: itemRows.reduce((s, r) => s + r.qty, 0),
        gross_paisa: itemRows.reduce((s, r) => s + r.gross_paisa, 0),
        discount_paisa: itemRows.reduce((s, r) => s + r.discount_paisa, 0),
        total_paisa: itemRows.reduce((s, r) => s + r.total_paisa, 0),
      };
      return { itemRows, itemTotals };
    }

    const res = await client.query(
      `SELECT s.branch_id, b.name AS branch_name,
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
              ${shiftDateSql("s.created_at", shift)}::text AS sale_date
         FROM retail_sales s
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE ${shiftDateSql("s.created_at", shift)} >= $1::date
          AND ${shiftDateSql("s.created_at", shift)} <= $2::date${branchSql}${deptSql}${nimbusSql}
        ORDER BY s.created_at ASC, s.id ASC`,
      values,
    );
    const rows: RetailReportSaleRow[] = res.rows.map((r) => ({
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
      sale_date: r.sale_date as string,
    }));
    // Split clarity (owner Dec 3, 2026): the split bucket keeps
    // its day-close math; alongside it, the per-tender totals of
    // the split portions over the same filtered rows, so the
    // screen can say what the Split column is made of.
    const split_breakdown = summarizeSplitLegs(
      res.rows
        .filter((r) => r.status === "completed" && r.payment_method === "split")
        .map((r) => parseStoredSplitLegs(r.split_legs)),
    );
    // Manual refunds tie to Day Close only on the unfiltered
    // bill view — a department/customer/item/supplier filter has
    // no manual-return attribution, so including them would mix.
    const unfiltered =
      requestedDeptId === null && customerId === null &&
      productId === null && supplierId === null;
    const manual = unfiltered
      ? manualReturnRows(
          await fetchDrawerAttribution(client, from, to, requestedBranchId),
        )
      : [];
    // By-day profit (owner Dec 30, 2026): Product Profit (G)
    // grouped onto this report's own shift days, under the same
    // filters — the screen merges it into the day rows only when
    // the user turns the columns on, and the export follows.
    const dailyProfit =
      profitAllowed && groupBy === "day"
        ? await fetchDailyProductProfit(client, from, to, {
            productId: productId ?? null,
            departmentId: requestedDeptId,
            customerId: customerId ?? null,
            supplierId: supplierId ?? null,
            branchId: requestedBranchId,
            shift,
          })
        : null;
    return {
      ...summarizeRetailSales(rows, groupBy, manual),
      split_breakdown,
      ...(dailyProfit
        ? {
            daily_profit: dailyProfit.days,
            daily_profit_totals: dailyProfit.totals,
          }
        : {}),
    };
  });

  return NextResponse.json({
    from,
    to,
    groupBy: groupByRaw,
    branches: branches.branches,
    branch_filter: requestedBranchId ?? "all",
    department_filter: requestedDeptId ?? "all",
    customer_filter: customerId ?? "all",
    product_filter: productId ?? "all",
    supplier_filter: supplierId ?? "all",
    ...report,
  });
}
