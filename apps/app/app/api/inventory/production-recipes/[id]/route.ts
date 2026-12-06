import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit, badRequest, isUuid, notFound } from "@/lib/api";
import { inventoryGate } from "@/lib/inventory-extras";

type Ctx = { params: Promise<{ id: string }> };

// DELETE /api/inventory/production-recipes/[id] — deactivate.
// Production runs reference the recipe forever, so it is never
// hard-deleted; reactivation is a PUT with isActive: true.
export async function DELETE(_req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid production recipe id");
  const row = await withTenant(session.tenantId, async (client) => {
    const res = await client.query(
      `UPDATE production_recipes SET is_active = false, updated_at = now()
        WHERE id = $1 RETURNING id, is_active`,
      [id],
    );
    if (res.rowCount === 0) return null;
    await audit(client, session, "inventory.production_recipe.deactivate", "production_recipe", id, {});
    return res.rows[0];
  });
  if (!row) return notFound("Production recipe not found");
  return NextResponse.json({ ok: true, productionRecipe: row });
}
