import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { varianceSummary, type PeriodFilters } from "@/lib/inventory";
import { parseReportFilters } from "@/lib/reports";

// GET /api/inventory/variance?from=&to=&branchId= — the period variance
// summary: count_variance movements grouped per ingredient, with the
// total shrinkage/gain value in paisa.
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
  const summary = await withTenant(session.tenantId, (client) =>
    varianceSummary(client, f),
  );
  return NextResponse.json({ variance: summary });
}
