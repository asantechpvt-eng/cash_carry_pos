import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { fetchCustomerSales } from "@/lib/retail-reports-c7-store";
import {
  fetchTenantName,
  parseReportRange,
  requireReportAccess,
  resolveReportBranch,
} from "@/lib/retail-report-route";

// GET /api/retail/reports/customer-sales?from=YYYY-MM-DD&to=YYYY-MM-DD
// — H Customer sales / visit analysis (DOE audit sweep, Nov 24
// 2026): per customer, visits (completed bills in the range — one
// bill is one visit), total spent net of returns, average bill,
// and first/last visit. Top spenders first. Bills with no
// customer attached aggregate into one "Walking Customer" row, so
// the totals tie: Σ visits == the completed bills in the range,
// Σ spent == Σ bill totals − Σ returns.
// Premium filters (owner Dec 7, 2026): ?customer_id=<uuid> narrows
// to one customer — screen, totals and export all follow it.
// Nimbus filters (owner Dec 7, 2026): ?department=<uuid>|general
// narrows to bills carrying a line in one department.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireReportAccess(session, "customer-sales");
  if (denied) return denied;
  const branch = await resolveReportBranch(session, new URL(req.url).searchParams.get("branch"));
  if ("denied" in branch) return branch.denied;
  const params = new URL(req.url).searchParams;
  const parsed = parseReportRange(params);
  if ("error" in parsed) return badRequest(parsed.error);
  const customerId = params.get("customer_id");
  if (customerId !== null && !isUuid(customerId)) {
    return badRequest("customer_id must be a valid id");
  }
  const department = params.get("department");
  if (department !== null && department !== "general" && !isUuid(department)) {
    return badRequest("department must be a valid id or 'general'");
  }
  const report = await withTenant(session.tenantId, async (client) => ({
    business_name: await fetchTenantName(client, session.tenantId),
    ...(await fetchCustomerSales(client, parsed.from, parsed.to, customerId ?? null, department ?? null, branch.branchId)),
  }));
  return NextResponse.json({ from: parsed.from, to: parsed.to, ...report });
}
