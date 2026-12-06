import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCustomerSales } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/customer-sales?from=YYYY-MM-DD&to=YYYY-MM-DD
// — H Customer sales / visit analysis (DOE audit sweep, Nov 24
// 2026): per customer, visits (completed bills in the range — one
// bill is one visit), total spent net of returns, average bill,
// and first/last visit. Top spenders first. Bills with no
// customer attached aggregate into one "Walking Customer" row, so
// the totals tie: Σ visits == the completed bills in the range,
// Σ spent == Σ bill totals − Σ returns.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session);
  if (denied) return denied;
  const parsed = parseReportRange(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCustomerSales(client, parsed.from, parsed.to)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
