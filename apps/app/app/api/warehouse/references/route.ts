import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { warehouseGate } from "@/lib/warehouse-server";
import { baseUnitOf } from "@/lib/inventory";

// GET /api/warehouse/references — the pickers' data for the
// Warehouse forms: active ingredients (with standing rates, so the
// purchase form can pre-fill the bill rate and the wastage/count
// forms can show units) and active suppliers. The existing
// /api/inventory/ingredients + /suppliers reads are owner/
// supervisor-only by design; the purchaser works those same lists
// here under the warehouse gate.
export async function GET() {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const data = await withTenant(session.tenantId, async (client) => {
    const ingredients = await client.query(
      `SELECT id, name, unit, purchase_unit_label, purchase_unit_qty,
              cost_per_unit_paisa, cost_rate_milli_paisa,
              section_id, supplier_id
         FROM ingredients
        WHERE is_active = true
        ORDER BY sort_order, name`,
    );
    const suppliers = await client.query(
      "SELECT id, name FROM suppliers WHERE is_active = true ORDER BY name",
    );
    // Kitchen sections feed the stock-count scope picker (Train 43 /
    // G12) — the purchaser counts per section from the warehouse
    // floor exactly like the owner's Inventory surface does.
    const sections = await client.query(
      "SELECT id, name, sort_order FROM inventory_sections WHERE is_active = true ORDER BY sort_order, name",
    );
    return {
      ingredients: ingredients.rows.map((r) => ({
        ...r,
        // base_unit is a derived field everywhere (lib/inventory.ts
        // baseUnitOf) — the unit-entry switchers read it to pick the
        // ingredient's family; purchase fields ride along so the
        // Direct Purchase lines can offer the pack side too.
        base_unit: baseUnitOf(String(r.unit)),
        purchase_unit_qty: r.purchase_unit_qty === null ? null : Number(r.purchase_unit_qty),
        cost_rate_milli_paisa: Number(r.cost_rate_milli_paisa ?? 0),
      })),
      suppliers: suppliers.rows,
      sections: sections.rows,
    };
  });
  return NextResponse.json(data);
}
