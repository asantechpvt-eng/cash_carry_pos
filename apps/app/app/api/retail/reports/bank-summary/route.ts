import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchBankSummary } from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/bank-summary?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-27 Day Wise Bank Summary: for each day, each bank, what
// reached it — card sales, bank transfers, bank deposits and till
// receivings by bank transfer / card (Dec 12: receiving was missing).
// Money with no bank recorded reads "Unassigned (no bank recorded)"
// so the summary still ties to the day's money.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "bank-summary");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const summary = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchBankSummary(client, parsed.from, parsed.to, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...summary });
}
