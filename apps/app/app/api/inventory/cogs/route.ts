import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { cogsReport, type PeriodFilters } from "@/lib/inventory";
import { parseReportFilters } from "@/lib/reports";

// GET /api/inventory/cogs?from=&to=&branchId= — theoretical food cost
// for a period: the net value of recipe deductions (deductions minus
// refund reversals, at their write-time cost snapshots) and the food
// cost % of gross sales — gross sales being Phase 4's definition
// (grand totals of orders with status 'paid'), so the percentage can
// never disagree with the sales reports.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const f: PeriodFilters = {
    from: parsed.filters.from,
    to: parsed.filters.to,
    branchId: parsed.filters.branchId,
  };
  const report = await withTenant(session.tenantId, (client) =>
    cogsReport(client, f),
  );
  return NextResponse.json({ cogs: report });
}
