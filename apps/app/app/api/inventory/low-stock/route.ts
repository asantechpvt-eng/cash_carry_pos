import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { fetchLowStock } from "@/lib/inventory";

// GET /api/inventory/low-stock[?branchId=…] — every tracked ingredient
// at or below its reorder level (stock ≤ reorder level). "Tracked"
// means the branch has movements for it or a reorder level was set:
// a brand-new ingredient nobody configured is not an alert.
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
  const branchId = new URL(req.url).searchParams.get("branchId");
  if (branchId !== null && !isUuid(branchId)) return badRequest("branchId is invalid");
  const rows = await withTenant(session.tenantId, (client) =>
    fetchLowStock(client, branchId),
  );
  return NextResponse.json({ lowStock: rows, count: rows.length });
}
