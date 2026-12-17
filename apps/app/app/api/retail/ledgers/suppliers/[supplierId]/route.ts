import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  isUuid,
  notFound,
  requireFeature,
  requireRole,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { fetchSupplierDetail } from "@/lib/retail-supplier-ledger-store";
import { outstandingPurchases } from "@/lib/retail-payment-allocation";
import {
  isLedgerRange,
  resolveLedgerBounds,
} from "@/lib/retail-ledgers";

type Ctx = { params: Promise<{ supplierId: string }> };

// GET /api/retail/ledgers/suppliers/[supplierId]?range=<range>&branch=<id|all> —
// one supplier's full ledger: profile, the range summary and every
// entry (purchases, returns, openings, payments, adjustments),
// newest first with a running balance.
// (Phase B/D3) ?branch=<id> narrows to one branch's attributable
// activity, same rule as the list route; branch cashiers see only
// their own branch.
export async function GET(req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant", "purchaser", "stock_keeper"]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["supplier_payment", "purchase", "reports_view"]);
  if (permDenied) return permDenied;
  const { supplierId } = await params;
  if (!isUuid(supplierId)) return notFound("Supplier not found");

  const url = new URL(req.url);
  const rangeRaw = url.searchParams.get("range") ?? "all-time";
  if (!isLedgerRange(rangeRaw)) return badRequest("Unknown ledger range");
  // (Dec 7, owner order) Custom Range: any From/To the owner picks
  // for a specific report — validated here, before any DB work.
  const from = url.searchParams.get("from") ?? undefined;
  const to = url.searchParams.get("to") ?? undefined;
  if (rangeRaw === "custom" && resolveLedgerBounds("custom", from, to) === null) {
    return badRequest("from/to must be valid dates in YYYY-MM-DD format, from on or before to");
  }
  const bounds = resolveLedgerBounds(
    rangeRaw, from, to,
    await withTenant(session.tenantId, (client) => fetchShiftSettings(client)),
  );

  const branchParam = url.searchParams.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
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
    requestedAll: branchParam === "all",
  });
  if ("error" in scoped) return forbidden(scoped.error);
  const branchId = effectiveListBranchId({
    businessType: meta.businessType,
    scope: scoped.scope,
  });

  const detail = await withTenant(session.tenantId, (client) =>
    fetchSupplierDetail(client, supplierId, bounds, { branchId }),
  );
  if (!detail) return notFound("Supplier not found");
  return NextResponse.json({
    range: rangeRaw,
    supplier: {
      ...detail,
      // (owner Dec 10) Outstanding purchases oldest-first so Pay
      // Supplier + slip show kitna maal, kitna paid, kitna baaki.
      outstanding_purchases: outstandingPurchases(
        detail.entries,
        ["purchase", "opening", "adjustment"],
        ["payment", "return", "adjustment"],
      ),
    },
    branch_filter: branchId ?? "all",
  });
}
