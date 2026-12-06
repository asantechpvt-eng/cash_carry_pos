import { NextResponse } from "next/server";
import { splitLegsFromStored } from "@/lib/retail-split";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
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

// GET /api/retail/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD&
//     groupBy=day|branch|counter&branch=<id|all>&department=<id|general|all>
// — the retail sales report (Retail POS C3). Owner/supervisor only,
// gated on retail_counter (035 business-type gate first).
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

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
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
  const denied = await requireRole(session, [...ROLES]);
  if (denied) return denied;

  const params = new URL(req.url).searchParams;
  const today = todayInTenantTz();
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
  if (!isRetailSalesGroupBy(groupByRaw)) {
    return badRequest("groupBy must be day, branch or counter");
  }
  const groupBy: RetailSalesGroupBy = groupByRaw;
  const branchParam = params.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const deptParam = params.get("department");
  const requestedDeptId =
    deptParam === null || deptParam === "all" ? null : deptParam;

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
    const res = await client.query(
      `SELECT s.branch_id, b.name AS branch_name,
              s.counter_no, s.cashier_user_id,
              u.full_name AS cashier_name,
              s.status, s.payment_method, s.split_legs,
              s.subtotal_paisa, s.discount_paisa, s.total_paisa,
              s.amount_received_paisa,
              (s.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS sale_date
         FROM retail_sales s
         LEFT JOIN branches b ON b.id = s.branch_id
         LEFT JOIN users u ON u.id = s.cashier_user_id
        WHERE (s.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
          AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date${branchSql}${deptSql}
        ORDER BY s.created_at ASC, s.id ASC`,
      values,
    );
    const rows: RetailReportSaleRow[] = res.rows.map((r) => ({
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
    return { ...summarizeRetailSales(rows, groupBy), split_breakdown };
  });

  return NextResponse.json({
    from,
    to,
    groupBy,
    branches: branches.branches,
    branch_filter: requestedBranchId ?? "all",
    department_filter: requestedDeptId ?? "all",
    ...report,
  });
}
