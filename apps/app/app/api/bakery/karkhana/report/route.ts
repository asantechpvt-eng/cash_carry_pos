import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  requireBakeryTenant,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchProductionReport } from "@/lib/bakery-karkhana-store";
import { KARKHANA_READ_ROLES, parseReportPeriod } from "@/lib/bakery-karkhana";

// Production report (Phase B/D4.5) — per-recipe output, raw-material
// consumption and wastage over a period, all tying to the completed
// production orders in that period. Same gates as the dashboard
// route; read-only.
async function gate(session: SessionClaims) {
  const bakeryDenied = await requireBakeryTenant(session);
  if (bakeryDenied) return bakeryDenied;
  const featureDenied = await requireFeature(session, "bakery_karkhana");
  if (featureDenied) return featureDenied;
  return requireRetailModule(session, "karkhana");
}

// GET /api/bakery/karkhana/report?from=YYYY-MM-DD&to=YYYY-MM-DD
// (both optional; default is the last 30 days ending today)
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const denied = await gate(session);
  if (denied) return denied;
  const roleDenied = await requireRole(session, [...KARKHANA_READ_ROLES]);
  if (roleDenied) return roleDenied;
  const params = new URL(req.url).searchParams;
  const period = parseReportPeriod({
    from: params.get("from"),
    to: params.get("to"),
  });
  if ("error" in period) return badRequest(period.error);
  const result = await withTenant(session.tenantId, (client) =>
    fetchProductionReport(client, period.from, period.to),
  );
  return NextResponse.json(result);
}
