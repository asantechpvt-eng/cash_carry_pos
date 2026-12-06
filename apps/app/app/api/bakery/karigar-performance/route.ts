import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireBakeryTenant,
  requireFeature,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { parsePerformancePeriod, performanceTotals } from "@/lib/karigar-performance";
import { fetchKarigarPerformance } from "@/lib/karigar-performance-store";

// GET /api/bakery/karigar-performance?preset=7d|30d|month (or
// ?from=YYYY-MM-DD&to=YYYY-MM-DD) — per-karigar output for the
// period: orders completed, units made, wastage, in progress now.
// Bakery tenants only, behind the bakery_karkhana module switch;
// full access for now, module gate via requireRetailModule (roles OFF today = full access) — roles come later.
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await requireBakeryTenant(session);
  if (denied) return denied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "karkhana");
  if (moduleDenied) return moduleDenied;
  const params = new URL(req.url).searchParams;
  const period = parsePerformancePeriod({
    preset: params.get("preset"),
    from: params.get("from"),
    to: params.get("to"),
  });
  const rows = await withTenant(session.tenantId, (client) =>
    fetchKarigarPerformance(client, period.from, period.to),
  );
  return NextResponse.json({ ...period, rows, totals: performanceTotals(rows) });
}
