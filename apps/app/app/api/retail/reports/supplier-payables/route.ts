import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import {
  badRequest,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { fetchPerBranchSupplierPayables } from "@/lib/retail-supplier-ledger-store";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import type { PerBranchPayables } from "@/lib/retail-supplier-ledger-store";
import {
  fetchTenantName,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/supplier-payables?branch=<id|all> —
// exact per-branch supplier payables (177, DoE Train B).
// Every branch's payable from the same fetchSupplierLedger the
// ledger screen uses (GRNs of the branch + stored-branch returns
// + stored-branch manual rows), so the report can never disagree
// with the per-branch ledger. ?branch=<id> narrows to one branch;
// the default (all) returns every branch plus the reconciliation:
// consolidated = Σ branches + unattributed, where unattributed is
// the legacy NULL-branch rows no branch can claim (manual rows +
// unattributable returns written before 177).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "supplier-payables");
  if (denied) return denied;

  const url = new URL(req.url);
  const branchParam = url.searchParams.get("branch");
  const parsedBranch = parseRetailBranchParam(branchParam);
  if ("error" in parsedBranch) return badRequest(parsedBranch.error);
  const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branchParam);
  if (branchRefused) return forbidden(branchRefused);
const requestedBranchId = lockedBranchId(branchLock, branchParam);

  // Explicit outcome union — see the note on GetOutcome in
  // day-close/cash-counts: without it TS normalises the
  // inferred union and `"error" in report` leaves report.error
  // as string | undefined.
  type ReportOutcome =
    | {
        business_name: string | null;
        branch_filter: string;
        branches: PerBranchPayables[];
        total_payable_paisa: number;
        consolidated_total_paisa: number;
        unattributed_paisa: number;
      }
    | { error: string };

  const report: ReportOutcome = await withTenant(session.tenantId, async (client) => {
    const businessName = await fetchTenantName(client, session.tenantId);
    const branchesRes = await client.query<{ id: string }>(
      "SELECT id FROM branches WHERE is_active = true",
    );
    const branchIds = branchesRes.rows.map((b) => b.id);
    if (requestedBranchId !== null && !branchIds.includes(requestedBranchId)) {
      return { error: "Unknown branch" } as const;
    }
    const full = await fetchPerBranchSupplierPayables(client);
    const branches =
      requestedBranchId === null
        ? full.branches
        : full.branches.filter((b) => b.branch_id === requestedBranchId);
    return {
      business_name: businessName,
      branch_filter: requestedBranchId ?? "all",
      branches,
      total_payable_paisa: branches.reduce(
        (s, b) => s + b.total_payable_paisa,
        0,
      ),
      consolidated_total_paisa: branchLock.isOwner ? full.consolidated_total_paisa : branches.reduce((s,b)=>s+b.total_payable_paisa,0),
      unattributed_paisa: branchLock.isOwner ? full.unattributed_paisa : 0,
    };
  });
  if ("error" in report) return badRequest(report.error);
  return NextResponse.json(report);
}
