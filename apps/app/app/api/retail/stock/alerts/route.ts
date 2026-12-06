import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
} from "@/lib/api";
import { requireRetailModule } from "@/lib/retail-roles";
import { fetchLowStockThreshold, fetchStockAlerts } from "@/lib/retail-stock-store";

// GET /api/retail/stock/alerts — the three stock alert lists:
//   low_stock     — products at or below the tenant's low-stock
//                   level (default 5 base units, migration 140 —
//                   the same level the stock screen classifies
//                   against, so the two never disagree);
//   expiring_soon — batches with qty on hand expiring within 30 days;
//   expired       — batches with qty on hand past their expiry date.
// Gated on retail_catalog (NOT a separate inventory key) for
// consistency with every other retail stock route — the retail pack
// has no "inventory" feature key of its own.
const READ_ROLES = ["owner", "supervisor", "cashier"] as const;

export async function GET() {
  const session = await requireSession();
  if (!session) return unauthorized();
  const featureDenied = await requireFeature(session, "retail_catalog");
  if (featureDenied) return featureDenied;
  const moduleDenied = await requireRetailModule(session, "stock");
  if (moduleDenied) return moduleDenied;
  const denied = await requireRole(session, [...READ_ROLES]);
  if (denied) return denied;
  const alerts = await withTenant(session.tenantId, async (client) => {
    const threshold = await fetchLowStockThreshold(client, session.tenantId);
    return fetchStockAlerts(client, undefined, threshold);
  });
  return NextResponse.json({ alerts });
}
