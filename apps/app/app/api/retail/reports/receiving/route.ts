import { NextResponse } from "next/server";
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
import { requirePermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { fetchReceivingReport } from "@/lib/retail-cash-movements-store";
import { currentShiftDate } from "@/lib/retail-shift-time";

// GET /api/retail/reports/receiving?from&to&branch=<id|all>
// Receiving Report (owner Dec 14, 2026: every kind of report
// from the Custom Report Builder — receiving had no report of
// its own). Every till receiving in the range with who it came
// from, its type and method. Owner/supervisor only, branch lock
// respected — the same gates as the Head Office report.
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant"]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "reports_view");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const today = currentShiftDate();
  const from = params.get("from") ?? today.slice(0, 8) + "01";
  const to = params.get("to") ?? today;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    return badRequest("from/to must be YYYY-MM-DD");
  }
  if (from > to) return badRequest("from must be on or before to");
  const branchParam = params.get("branch");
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
  const role = await sessionRole(session);
  const scoped = resolveReportScope({
    role,
    businessType: meta.businessType,
    userBranchId: meta.userBranchId,
    mainBranchId: meta.mainBranchId,
    userId: session.userId,
    requestedBranchId: parsedBranch.branchId,
    requestedAll: branchParam === "all",
    requestedCounterNo: null,
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = scoped.scope.branchId;

  const rows = await withTenant(session.tenantId, (client) =>
    fetchReceivingReport(client, from, to, branchId),
  );
  return NextResponse.json({
    from,
    to,
    rows,
    totals: {
      count: rows.length,
      amount_paisa: rows.reduce((s, r) => s + r.amount_paisa, 0),
    },
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
