import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCustomerAgeing } from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  parseAsOfDate,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/customer-ageing?asOf=YYYY-MM-DD — A-25
// Ageing Receivable Report: every customer with an open balance,
// aged FIFO into Current (0–30) / 31–60 / 61–90 / Over 90 days.
// The bucket totals tie exactly to the total outstanding, which
// ties exactly to the credit ledger (SUM of credit_transactions).
// asOf defaults to Karachi today.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "customer-ageing");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseAsOfDate(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const ageing = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCustomerAgeing(client, new Date(`${parsed.asOf}T00:00:00Z`), branch.branchId)),
  }));
  return NextResponse.json({ as_of: parsed.asOf, ...ageing });
}
