import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchBankDeposits } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/bank-deposits?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-21 Bank Deposit Summary: every bank deposit in the range,
// grouped by day and by bank. A deposit with no bank recorded reads
// "Unassigned (no bank recorded)" so the summary still ties to the
// day's money.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session);
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchBankDeposits(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
