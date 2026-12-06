import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { dealsOverview } from "@/lib/deals-overview";

// GET /api/promotions/deals-overview — the Combos & Deals overview:
// stats over the EXISTING deals from canonical order data (savings
// from prices stored on each order). Same gate as the rest of the
// Promotions page: owner/supervisor, promotions feature on.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "promotions");
  if (featureDenied) return featureDenied;
  const overview = await withTenant(session.tenantId, (client) =>
    dealsOverview(client),
  );
  return NextResponse.json({ overview });
}
