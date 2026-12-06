import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { DEMAND_READ_ROLES } from "@/lib/section-inventory";
import { fetchPurchaseList } from "@/lib/section-inventory-server";

// GET /api/inventory/demands/purchase-list — every APPROVED demand's
// lines grouped by the ingredient's usual vendor (069): what to buy,
// from whom. "No vendor" comes last. Owner/supervisor + the purchaser
// (071) — this list is the purchaser's work queue.
export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const roleDenied = await requireRole(session, DEMAND_READ_ROLES);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "desi_section_inventory");
  if (featureDenied) return featureDenied;
  const groups = await withTenant(session.tenantId, (client) =>
    fetchPurchaseList(client),
  );
  return NextResponse.json({ groups });
}
