import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  branchLockRefused,
  fetchActorBranchLock,
  lockedBranchId,
} from "@/lib/branch-stock";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
  forbidden,
  sessionRole,
} from "@/lib/api";
import { fetchAuditReport } from "@/lib/retail-audit-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/audit?from=YYYY-MM-DD&to=YYYY-MM-DD
// (&branch=<id|all>, &q=<item>) — Audit Stock Report (owner Dec 8,
// 2026): every counted audit line in the range, with variance qty
// and amount (loss RED, gain GREEN on screen) and loss/gain
// totals. Date is the audit's own date (audit_date).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "audit");
  if (denied) return denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const branch = params.get("branch");
  if (branch !== null && branch !== "all" && !isUuid(branch)) {
    return badRequest("branch must be a valid id or 'all'");
  }
const branchRole = await sessionRole(session);
  const branchLock = await withTenant(session.tenantId, (client) =>
    fetchActorBranchLock(client, session.tenantId, session.userId, branchRole),
  );
  const branchRefused = branchLockRefused(branchLock, branch);
  if (branchRefused) return forbidden(branchRefused);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchAuditReport(client, {
      from: parsed.from,
      to: parsed.to,
      branchId: lockedBranchId(branchLock, branch),
      q: params.get("q"),
    })),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
