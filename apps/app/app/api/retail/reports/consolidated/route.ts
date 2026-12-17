import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchMyPermissions, requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchConsolidatedReport } from "@/lib/retail-consolidated-store";
import { currentShiftDate } from "@/lib/retail-shift-time";

// GET /api/retail/reports/consolidated?from=YYYY-MM-DD&to=YYYY-MM-DD&
//     branch=<id|all>&department=<id|general|all>
// — the consolidated report (Phase B/D5, spec §3.6): per-branch and
// chain-consolidated sales + profit ESTIMATE (batch-COGS estimate,
// as retail does today), per-branch stock value + credit
// outstanding, per-department sales + profit cards, expiry alerts,
// and the supplier ledger (consolidated + per-branch attributable
// — see supplier_limitation in the response). Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
//
// Reconciliation: the chain row is Σ branches by construction, and
// Σ departments == the range's line totals by construction (the
// department snapshot on retail_sale_items). The supplier section
// carries its attribution limitation in the response itself.
const ROLES = ["owner", "supervisor"] as const;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 366;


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
  const permDenied = await requirePermission(session, "report:consolidated");
  if (permDenied) return permDenied;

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

  const report = await withTenant(session.tenantId, async (client) => {
    const branches = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    if (
      requestedBranchId !== null &&
      !branches.rows.some((b) => b.id === requestedBranchId)
    ) {
      return { error: "Unknown branch" as const };
    }
    const departments = await client.query<{ id: string }>(
      "SELECT id FROM departments WHERE is_active = true",
    );
    if (
      requestedDeptId !== null &&
      requestedDeptId !== "general" &&
      !departments.rows.some((d) => d.id === requestedDeptId)
    ) {
      return { error: "Unknown department" as const };
    }
    return fetchConsolidatedReport(client, {
      from,
      to,
      branchId: requestedBranchId,
      departmentId: requestedDeptId,
    });
  });
  if ("error" in report) return badRequest(report.error);
  if (!(await fetchMyPermissions(session)).includes("profit_view")) {
    // See profit tick: sales figures stay, profit/cost go.
    for (const row of report.per_branch) {
      (row as { profit_estimate_paisa: number | null }).profit_estimate_paisa = null;
    }
    (report.chain as { profit_estimate_paisa: number | null }).profit_estimate_paisa = null;
    for (const d of report.departments_cards) {
      (d as { profit_estimate_paisa: number | null; cost_paisa: number | null }).profit_estimate_paisa = null;
      (d as { cost_paisa: number | null }).cost_paisa = null;
    }
    for (const row of report.stock_by_branch) {
      (row as { stock_value_paisa: number | null }).stock_value_paisa = null;
    }
  }
  if (!branchLock.isOwner) {
    // Branch-locked staff never see chain-wide credit totals.
    report.credit_total_outstanding_paisa = report.credit_by_branch.reduce(
      (s, c) => s + c.outstanding_paisa, 0);
    report.credit_unallocated_paisa = 0;
  }
  return NextResponse.json(report);
}
