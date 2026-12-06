import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, badRequest, requireSession, sessionRole, unauthorized, requireFeature } from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import { theftRadar } from "@/lib/reports-full";

// GET /api/reports/theft-radar?from=&to=&branchId=&cashierId=
// Theft Radar (Phoenix parity): per-staff voids / refunds / discounts /
// session cash variance over the period, flags against the tenant's
// stored limits, and the underlying event list. Every figure comes
// from the same canonical rows as the other reports (orders,
// order_voids, till_sessions), so the radar always reconciles.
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
    theftRadar(client, session.tenantId, parsed.filters),
  );
  return NextResponse.json({ ...report, viewer_role: await sessionRole(session) });
}
