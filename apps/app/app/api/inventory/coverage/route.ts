import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { recipeCoverage } from "@/lib/inventory";

// GET /api/inventory/coverage — recipe coverage of the ACTIVE menu:
// how many items carry a base recipe, the percentage, and the NAMES of
// the unmapped items. Coverage gaps are a visible number, never a
// silent statistic (the competitor failure this module exists to beat).
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const coverage = await withTenant(session.tenantId, (client) =>
    recipeCoverage(client),
  );
  return NextResponse.json({ coverage });
}
