import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchReceivablePayable } from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/receivable-payable?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-05 combined Receivable and Payable Report: what customers owe
// the shop and what the shop owes suppliers, side by side, with the
// net position. The range filters the billed/paid activity columns
// only; the outstanding figures are always all-time, so they
// reconcile exactly with the customer + supplier ledgers.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "receivable-payable");
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchReceivablePayable(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
