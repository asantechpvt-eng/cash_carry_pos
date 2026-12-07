import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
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
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  // Premium filters (owner Dec 7, 2026): ?department=<uuid>|general
  // narrows to one department.
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchDiscountedItems(client, parsed.from, parsed.to, department ?? null)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
