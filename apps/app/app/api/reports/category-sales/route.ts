import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { categorySales } from "@/lib/reports-full";

// GET /api/reports/category-sales?from=&to=&branchId=&cashierId=&limit=
// Category Sales (Phase 8, M11): sold qty + gross per category with sub-category rollup; root categories + Deals + Uncategorized sum to the Items Sold total over the same scope.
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
    categorySales(client, parsed.filters),
  );
  return NextResponse.json(report);
}
