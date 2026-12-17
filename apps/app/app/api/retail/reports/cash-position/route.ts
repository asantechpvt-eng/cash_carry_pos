import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCashPosition } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/cash-position?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-23 Daily Cash Position: one row per day, the cash that should
// be in the drawer at the end of it (float + inflows − outflows),
// against the physically counted cash and the variance. Card,
// bank-transfer, credit and COD sales are shown as info only —
// that money is not in the drawer.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "cash-position");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCashPosition(client, parsed.from, parsed.to, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
