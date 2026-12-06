import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  badRequest,
  isUuid,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { DEMAND_MANAGER_ROLES } from "@/lib/section-inventory";
import { sectionConsumptionReport } from "@/lib/section-inventory-server";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/inventory/section-report?from=&to=&branchId= — per-section
// stock received vs consumed for a period (069), attributed by each
// ingredient's home-section tag. Owner/supervisor only — the
// purchaser never sees the report (071).
export async function GET(req: Request) {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, DEMAND_MANAGER_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  const branchId = q.get("branchId");
  for (const [label, v] of [["from", from], ["to", to]] as const) {
    if (v !== null && !DATE_RE.test(v)) return badRequest(`${label} must be YYYY-MM-DD`);
  }
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const report = await withTenant(session.tenantId, (client) =>
    sectionConsumptionReport(client, { from, to, branchId }),
  );
  return NextResponse.json(report);
}
