import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { requirePermission } from "@/lib/retail-permissions";
import { fetchLowStockThreshold, fetchStockAlerts } from "@/lib/retail-stock-store";
import { resolveBranchStockScope } from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { fetchRetailPhase1Settings } from "@/lib/retail-phase1-settings-store";

// GET /api/retail/stock/alerts — the three stock alert lists:
//   low_stock     — products at or below the tenant's low-stock
//                   level (default 5 base units, migration 140 —
//                   the same level the stock screen classifies
//                   against, so the two never disagree);
//   expiring_soon — batches with qty on hand expiring within the
//                   tenant's warning window (retail_expiry_warning_days,
//                   migration 202, default 30 days);
//   expired       — batches with qty on hand past their expiry date.
// Gated on retail_catalog (NOT a separate inventory key) for
// consistency with every other retail stock route — the retail pack
// has no "inventory" feature key of its own.
//
// (Dec 8, 2026 — branch-wise stock) ?branch=<id|all> narrows the
// lists to one branch's batches, so the alerts always agree with
// the Stock screen's per-branch table. A branch cashier sees only
// their own branch; head office sees all or one branch by request.
const READ_ROLES = ["owner", "supervisor", "cashier", "salesman", "stock_keeper", "accountant", "purchaser", "karigar"] as const;

export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const permDenied = await requirePermission(session, "stock_view");
  if (permDenied) return permDenied;
  const url = new URL(req.url);
  const parsedBranch = parseRetailBranchParam(url.searchParams.get("branch"));
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const requestedBranchId = parsedBranch.branchId;
  const meta = await withTenant(session.tenantId, (client) =>
    fetchReportScopeMeta(client, session.tenantId, session.userId),
  );
  if (
    requestedBranchId !== null &&
    !meta.branches.some((b) => b.id === requestedBranchId)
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
    requestedBranchId,
    requestedAll: url.searchParams.get("branch") === "all",
  });
  if ("error" in scoped) {
    return NextResponse.json({ error: scoped.error }, { status: 403 });
  }
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });
  const alerts = await withTenant(session.tenantId, async (client) => {
    const threshold = await fetchLowStockThreshold(client, session.tenantId);
    const stockScope = await resolveBranchStockScope(
      client,
      session.tenantId,
      branchId,
    );
    const settings = await fetchRetailPhase1Settings(client);
    return fetchStockAlerts(
      client,
      undefined,
      threshold,
      stockScope,
      settings.retail_expiry_warning_days,
    );
  });
  return NextResponse.json({
    alerts,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
