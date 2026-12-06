import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { dailySales, parseReportFilters, salesByType } from "@/lib/reports";

// GET /api/reports/daily-sales?from=&to=&branchId=&cashierId=
// Per trading day (the Karachi calendar day): orders, subtotal, discounts,
// service, tax, gross, refunds, net and average bill — the stored
// engine figures, grouped, nothing recomputed.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "reports");
  if (featureDenied) return featureDenied;
  const denied = await requireRole(session, ["owner", "supervisor"], { pin: true });
  if (denied) return denied;
  const parsed = parseReportFilters(new URL(req.url).searchParams);
  if ("error" in parsed) return badRequest(parsed.error);
  const report = await withTenant(session.tenantId, async (client) => {
    const [daily, byType] = await Promise.all([
      dailySales(client, parsed.filters),
      salesByType(client, parsed.filters),
    ]);
    return { ...daily, byType: byType.byType };
  });
  return NextResponse.json(report);
}
