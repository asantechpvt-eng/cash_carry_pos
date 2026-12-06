import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { hourlySales } from "@/lib/reports-full";

// GET /api/reports/hourly-sales?from=&to=&branchId=&cashierId=&limit=
// Hourly Sales (Phase 8, M11): paid orders + gross per hour of each trading day (midnight PKT boundary — the calendar day), peak hour marked. Figures are the stored engine totals — the hours sum to Daily Sales gross over the same scope.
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
    hourlySales(client, parsed.filters),
  );
  return NextResponse.json(report);
}
