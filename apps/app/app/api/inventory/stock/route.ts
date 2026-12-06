import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, requireRole, requireSession, unauthorized, requireFeature,} from "@/lib/api";
import { fetchStockLevels } from "@/lib/inventory";

// GET /api/inventory/stock?branchId=… — current stock per ingredient for
// one branch, summed live from the append-only ledger (never a cached
// balance), each row carrying its low-stock flag (stock ≤ reorder).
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
  if (!branchId || !isUuid(branchId)) return badRequest("branchId is required");
  const levels = await withTenant(session.tenantId, (client) =>
    fetchStockLevels(client, branchId),
  );
  const totalValue = levels.reduce((a, l) => a + l.stock_value_paisa, 0);
  return NextResponse.json({
    stock: levels,
    total_value_paisa: totalValue,
    low_stock_count: levels.filter((l) => l.low_stock).length,
  });
}
