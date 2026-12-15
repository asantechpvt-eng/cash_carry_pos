import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  forbidden,
  requireSession,
  sessionRole,
  unauthorized,
} from "@/lib/api";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import { parseRetailBranchParam } from "@/lib/retail-stock";
import { fetchBankDeposits } from "@/lib/retail-reports-c7-store";
import { fetchBankBalances } from "@/lib/retail-money-movement-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/bank-deposits?from=YYYY-MM-DD&to=YYYY-MM-DD&branch=<id|all>
// — A-21 Bank Deposit Summary: every way money reached the bank in
// the range — bank-paid bills, the bank leg of split bills, and
// drawer cash deposits — grouped by day and by bank. (Owner Dec 8,
// 2026: bank bills and split bank legs were missing; the report
// read drawer deposits only.) A row with no bank recorded reads
// "Unassigned (no bank recorded)" so the summary still ties to the
// day's money. Branch lock: staff are bound to their own branch
// server-side; only the owner picks a branch or sees all.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "bank-deposits");
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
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

  const result = await withTenant(session.tenantId, async (client) => {
    const branchesRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
    );
    if (
      requestedBranchId !== null &&
      !branchesRes.rows.some((b) => b.id === requestedBranchId)
    ) {
      return null;
    }
    return {
      business_name: await fetchTenantName(client, session.tenantId),
      branches: branchesRes.rows,
      branch_filter: requestedBranchId ?? "all",
      ...(await fetchBankDeposits(client, parsed.from, parsed.to, requestedBranchId)),
      bank_balances: await fetchBankBalances(client),
    };
  });
  if (result === null) return badRequest("Unknown branch");
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...result });
}
