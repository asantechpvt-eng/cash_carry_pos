import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchDiscountedItems } from "@/lib/retail-discounted-items-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/discounted-items?from=YYYY-MM-DD&to=YYYY-MM-DD
// — Discounted Items Detail (Candela J23, 190, Candela
// completion T7): every completed sale line in the range whose
// stored per-line discount is above zero — product, qty, rate
// before the discount, the discount and the net line total,
// with the bill's cashier. Money is line-level stored figures
// (gross = line total + discount); bill-level discount/tax/
// adjustment are not spread. Totals tie to the discounted
// lines in the range.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session);
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchDiscountedItems(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
