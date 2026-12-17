import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCustomerReceipts } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/customer-receipts?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-09 Date Wise Customer Receipt / Payment: every credit-ledger
// entry in the range (billed, received, adjustments, openings) with
// a running outstanding balance that starts at the all-time balance
// before `from`, so the last row IS the outstanding at `to`.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "customer-receipts");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  // Custom Report Builder "Receipts" (owner Dec 7, 2026): one
  // customer only.
  const customerId = new URL(req.url).searchParams.get("customer_id");
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customer_id must be a valid id");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCustomerReceipts(
      client,
      parsed.from,
      parsed.to,
      customerId ?? null,
      branch.branchId,
    )),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
