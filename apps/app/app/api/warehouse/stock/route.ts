import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid } from "@/lib/api";
import { resolveBranchId } from "@/lib/section-inventory-server";
import { fetchWarehouseStock, warehouseGate } from "@/lib/warehouse-server";

// GET /api/warehouse/stock?branchId=&sectionId=&lowOnly=&q= — the
// warehouse stock list for one branch: fetchStockLevels rows (qty,
// exact-rate value, low-stock flag — the Inventory page's figures)
// joined with each ingredient's home section tag + usual vendor.
// Filters are presentational (section / low-stock only / text) and
// applied to the same rows, so a filtered list can never show a
// different qty or value than the unfiltered one. Section fields
// are null when the tenant has no sections surface.
export async function GET(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const q = new URL(req.url).searchParams;
  const branchParam = q.get("branchId");
  if (branchParam !== null && !isUuid(branchParam)) {
    return badRequest("branchId is invalid");
  }
  const sectionId = q.get("sectionId");
  if (sectionId !== null && sectionId !== "none" && !isUuid(sectionId)) {
    return badRequest("sectionId is invalid");
  }
  const lowOnly = q.get("lowOnly") === "true";
  const text = (q.get("q") ?? "").trim().toLowerCase();
  const data = await withTenant(session.tenantId, async (client) => {
    const branchId = await resolveBranchId(client, branchParam);
    if (!branchId) return null;
    const { rows, sectionsEnabled, sections } = await fetchWarehouseStock(
      client,
      session.tenantId,
      branchId,
    );
    const filtered = rows.filter((r) => {
      if (sectionId === "none" && r.section_id !== null) return false;
      if (sectionId && sectionId !== "none" && r.section_id !== sectionId) return false;
      if (lowOnly && !r.low_stock) return false;
      if (text && !r.name.toLowerCase().includes(text)) return false;
      return true;
    });
    return {
      branch_id: branchId,
      sections_enabled: sectionsEnabled,
      sections,
      stock: filtered,
      total_value_paisa: filtered.reduce((a, l) => a + l.stock_value_paisa, 0),
    };
  });
  if (!data) return badRequest("No active branch found");
  return NextResponse.json(data);
}
