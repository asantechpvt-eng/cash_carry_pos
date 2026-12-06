import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { fbrSalesReport } from "@/lib/fbr";

// GET /api/reports/fbr-sales?from=&to=&branchId=
// FBR Sales (Phase 9, M13): the fiscal register — invoiced orders with
// their FBR numbers, totals and tax. Scope follows the order's stored
// trading_day (the fiscal day). The tax total must equal Tax Collected
// over the same scope whenever every paid order was invoiced.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, (client) =>
    fbrSalesReport(client, parsed.filters),
  );
  return NextResponse.json(report);
}
