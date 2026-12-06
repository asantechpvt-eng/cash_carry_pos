import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid } from "@/lib/api";
import { parseReportFilters } from "@/lib/reports";
import {
  fetchSupplierPurchases,
  fetchSupplierReceipts,
  warehouseGate,
} from "@/lib/warehouse-server";

// GET /api/warehouse/suppliers?from=&to=&supplierId= — per-supplier
// purchase totals for the period (SUM of GRN line values at the PO
// lines' agreed costs), each supplier's last-ever purchase date,
// and the period's receipt history (bill number, lines, totals,
// who received). Source: the 017 goods-receipt store — PO receives
// and Warehouse direct purchases alike. Demand receives record no
// supplier and are therefore not attributed here (they still count
// in stock and in the period report's Purchases line).
export async function GET(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const parsed = parseReportFilters(q);
  if ("error" in parsed) return badRequest(parsed.error);
  const supplierId = q.get("supplierId");
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplierId is invalid");
  }
  const f = { from: parsed.filters.from, to: parsed.filters.to };
  const data = await withTenant(session.tenantId, async (client) => {
    const suppliers = await fetchSupplierPurchases(client, f);
    const receipts = await fetchSupplierReceipts(client, {
      ...f,
      supplierId,
      limit: 100,
    });
    return { suppliers, receipts };
  });
  return NextResponse.json(data);
}
