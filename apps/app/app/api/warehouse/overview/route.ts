import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid } from "@/lib/api";
import { fetchStockLevels, stockInOutReport } from "@/lib/inventory";
import { resolveBranchId } from "@/lib/section-inventory-server";
import { sectionsEnabled, warehouseGate } from "@/lib/warehouse-server";

// GET /api/warehouse/overview?branchId= — the Warehouse header cards
// for one branch: total stock value, items in stock, low-stock
// count (fetchStockLevels — the Inventory page's own figures) and
// today's stock in / out in Rs (Train 31's stockInOutReport with
// its default period = the current trading day, from the canonical
// helpers in lib/inventory.ts/lib/reports.ts). When the tenant has
// the desi sections surface, the pending-demands count rides along
// for the screen's demands strip; otherwise sections is null and
// no demand block renders.
export async function GET(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const branchParam = new URL(req.url).searchParams.get("branchId");
  if (branchParam !== null && !isUuid(branchParam)) {
    return badRequest("branchId is invalid");
  }
  const data = await withTenant(session.tenantId, async (client) => {
    const branchId = await resolveBranchId(client, branchParam);
    if (!branchId) return null;
    const levels = await fetchStockLevels(client, branchId);
    const today = await stockInOutReport(client, {
      from: null,
      to: null,
      branchId,
    });
    let sections: { pending_demands: number } | null = null;
    if (await sectionsEnabled(client, session.tenantId)) {
      const pending = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM stock_demands WHERE status = 'pending'",
      );
      sections = { pending_demands: pending.rows[0]?.n ?? 0 };
    }
    return {
      branch_id: branchId,
      total_value_paisa: levels.reduce((a, l) => a + l.stock_value_paisa, 0),
      items_in_stock: levels.filter((l) => l.stock_qty > 0).length,
      ingredients_total: levels.length,
      low_stock_count: levels.filter((l) => l.low_stock).length,
      today: {
        in_value_paisa: today.totals.in_value_paisa,
        out_value_paisa: today.totals.out_value_paisa,
        net_value_paisa: today.totals.net_value_paisa,
        breakdown: today.breakdown,
      },
      sections,
    };
  });
  if (!data) return badRequest("No active branch found");
  return NextResponse.json(data);
}
