import { NextResponse } from "next/server";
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
import { fetchMyPermissions, requirePermission } from "@/lib/retail-permissions";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchTopSelling } from "@/lib/retail-top-selling-store";
import { isIsoDate } from "@/lib/retail-date-filter";

// GET /api/retail/reports/top-selling?days=7|30|90&limit=20&category=<name>&branch=<id|all> — the
// (Dec 17, 2026 date filter: ?from=YYYY-MM-DD&to=YYYY-MM-DD picks
// an exact window — Today / Yesterday / This month / custom — and
// wins over days when both are sent.)
// Top Selling ranking (Phase 5, Xona parity). Owner/supervisor
// only, gated on retail_counter (035 business-type gate first).
//
// Ranked by REVENUE over the window's completed sales, with units
// sold, bills, average price and profit per product. Profit is the
// gross profit ESTIMATE (revenue − lines at current product cost,
// the lib/retail-dashboard.ts convention) and is named
// "Profit (est.)" on screen and in exports.
const ROLES = ["owner", "supervisor"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_counter");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "reports");
  if (moduleDenied) return moduleDenied;
  const permDenied = await requirePermission(session, "report:top-selling");
  if (permDenied) return permDenied;

  const params = new URL(req.url).searchParams;
  const daysRaw = params.get("days") ?? "30";
  const days = Number(daysRaw);
  if (!["7", "30", "90"].includes(daysRaw) || !Number.isInteger(days)) {
    return badRequest("days must be 7, 30 or 90");
  }
  const fromParam = params.get("from");
  const toParam = params.get("to");
  if (
    (fromParam === null) !== (toParam === null) ||
    (fromParam !== null && !isIsoDate(fromParam)) ||
    (toParam !== null && !isIsoDate(toParam)) ||
    (fromParam !== null && toParam !== null && fromParam > toParam)
  ) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  const limitRaw = params.get("limit") ?? "20";
  const limit = Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return badRequest("limit must be between 1 and 100");
  }
  // Premium filters (owner Dec 7, 2026): ?department=<uuid>|general
  // narrows the ranking to one department.
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  // Fast moving items (owner Dec 8, 2026): ?category=<name> narrows
  // the ranking to one category ("uncategorised" = blank/NULL
  // category). Exact match on the free-text category, trimmed.
  const categoryRaw = params.get("category");
  const category = categoryRaw === null ? null : categoryRaw.trim();
  if (category !== null && (category.length === 0 || category.length > 120)) {
    return badRequest("category must be between 1 and 120 characters");
  }
  // Branch Switcher (owner Dec 8, 2026): ?branch=<id|all> narrows the
  // ranking to one branch; "all" (the default) is the chain view.
  // Same rule as the sales report — the branch list comes back so the
  // screen renders its picker only when the tenant has > 1 branch.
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

  const { report, branches } = await withTenant(session.tenantId, async (client) => {
    const branchesRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    if (
      requestedBranchId !== null &&
      !branchesRes.rows.some((b) => b.id === requestedBranchId)
    ) {
      return { report: null, branches: branchesRes.rows };
    }
    const report = await fetchTopSelling(client, {
      tenantId: session.tenantId,
      days,
      limit,
      departmentId: department ?? null,
      category,
      branchId: requestedBranchId,
      from: fromParam,
      to: toParam,
    });
    return { report, branches: branchesRes.rows };
  });
  if (report === null) return badRequest("Unknown branch");

  const canSeeProfit = (await fetchMyPermissions(session)).includes("profit_view");
  return NextResponse.json({
    ...report,
    rows: canSeeProfit
      ? report.rows
      : report.rows.map((r) => ({ ...r, profit_paisa: null, cost_paisa: null })),
    totals: canSeeProfit
      ? report.totals
      : { ...report.totals, profit_paisa: null },
    branches,
    branch_filter: requestedBranchId ?? "all",
  });
}
