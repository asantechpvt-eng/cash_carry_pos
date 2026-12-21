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
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";
import { requireAnyPermission } from "@/lib/retail-permissions";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import {
  effectiveListBranchId,
  fetchReportScopeMeta,
  resolveReportScope,
} from "@/lib/retail-counter-session";
import { fetchSupplierLedger } from "@/lib/retail-supplier-ledger-store";
import {
  isLedgerRange,
  resolveLedgerBounds,
  ledgerRowStatus,
} from "@/lib/retail-ledgers";

// Retail Supplier Ledger API (Xona parity Phase 4). The payables
// khata: purchases from received GRNs (038), sent purchase-return
// claims (059) and opening/payment/adjustment rows in
// supplier_transactions (141).
//
// GET /api/retail/ledgers/suppliers?range=<range>&branch=<id|all> —
// every supplier with their ledger position for the range: total,
// purchase pending, manual pending, manual paid (all in-range) and
// the remaining balance (ALL-TIME — it reconciles exactly with the
// payable rule, whatever the range). `range` defaults to all-time.
// Gated on retail_catalog (the GRN/stock family), like the screens
// the purchases come from.
//
// (Phase B/D3) ?branch=<id> narrows to one branch's attributable
// activity (GRN purchases of that branch + RTV claims attributed
// to it — see fetchActivity). Since 177 (DoE Train B) the manual
// opening/payment/adjustment rows carry a branch too, so a
// per-branch balance is now the EXACT per-branch payable — see
// GET /api/retail/reports/supplier-payables for the per-branch
// report with its reconciliation. Branch cashiers see only their
// own branch; head office sees all (or one branch). Retail is
// branch-scoped since Dec 8, 2026 (owner order: two branches), so
// the ledger narrows per branch there too.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "ledgers");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, ["owner", "supervisor", "cashier", "accountant", "purchaser", "stock_keeper"]);
  if (denied) return denied;
  const permDenied = await requireAnyPermission(session, ["supplier_payment", "purchase", "reports_view", "report:supplier-ledgers"]);
  if (permDenied) return permDenied;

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

  const ledger = await withTenant(session.tenantId, (client) =>
    fetchSupplierLedger(client, bounds, { branchId }),
  );
  const rows = ledger.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    address: r.address,
    contact_name: r.contact_name,
    is_linked: r.is_linked,
    total_paisa: r.summary.totalPaisa,
    purchase_pending_paisa: r.summary.purchasePendingPaisa,
    manual_pending_paisa: r.summary.manualPendingPaisa,
    manual_paid_paisa: r.summary.manualPaidPaisa,
    remaining_balance_paisa: r.summary.remainingBalancePaisa,
    status: ledgerRowStatus(r.summary.remainingBalancePaisa),
  }));
  const totals = rows.reduce(
    (t, r) => ({
      total_paisa: t.total_paisa + r.total_paisa,
      purchase_pending_paisa: t.purchase_pending_paisa + r.purchase_pending_paisa,
      manual_pending_paisa: t.manual_pending_paisa + r.manual_pending_paisa,
      manual_paid_paisa: t.manual_paid_paisa + r.manual_paid_paisa,
      remaining_balance_paisa:
        t.remaining_balance_paisa + r.remaining_balance_paisa,
    }),
    {
      total_paisa: 0,
      purchase_pending_paisa: 0,
      manual_pending_paisa: 0,
      manual_paid_paisa: 0,
      remaining_balance_paisa: 0,
    },
  );
  return NextResponse.json({
    range: rangeRaw,
    rows,
    totals,
    branch_filter: branchId ?? "all",
    all_branches: meta.branches
      .filter((b) => b.is_active)
      .map((b) => ({ id: b.id, name: b.name })),
  });
}
