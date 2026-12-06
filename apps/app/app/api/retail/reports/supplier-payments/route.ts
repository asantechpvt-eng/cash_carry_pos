import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchSupplierPayments } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/supplier-payments?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-10 Date Wise Supplier Payments: money paid to suppliers in
// the range, by day and by supplier. Purchases are deliberately NOT
// here — a received GRN is the purchase truth and lives on the
// purchases report, so this can never double-count a purchase.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session);
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchSupplierPayments(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
