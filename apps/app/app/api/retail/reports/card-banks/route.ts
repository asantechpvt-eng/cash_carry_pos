import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCardBankLegs } from "@/lib/retail-reports-a-suite-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/card-banks?from=YYYY-MM-DD&to=YYYY-MM-DD
// — A-22 (day-wise card by bank) + A-26 (card by bank) in one
// response: the same legs grouped two ways, so the two views can
// never disagree. A leg with no bank recorded (sales from before
// the bank field existed, or made while the tenant had no banks)
// reads "Unassigned (no bank recorded)".
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "card-banks");
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const grouped = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCardBankLegs(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...grouped });
}
