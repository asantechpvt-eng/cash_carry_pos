import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  requireRole,
  requireSession,
  unauthorized,
  requireFeature,
} from "@/lib/api";

type Ctx = { params: Promise<{ id: string }> };

// DELETE /api/inventory/recipes/[id] — un-map an item (or variant).
// The item drops out of recipe coverage and its future sales land in
// orders.inventory_unmapped, where the gap stays visible.
export async function DELETE(_req: Request, { params }: Ctx) {
  const session = await requireSession();
  if (!session) return unauthorized();
  // Role gate (RBAC completion): inventory is owner/supervisor
  // only. Stock deduction itself happens server-side at payment
  // time, so no operational screen needs these endpoints.
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return roleDenied;
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return featureDenied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid recipe id");
  const deleted = await withTenant(session.tenantId, async (client) => {
    const res = await client.query("DELETE FROM recipes WHERE id = $1", [id]);
    if (res.rowCount === 0) return false;
    await audit(client, session, "inventory.recipe.delete", "recipe", id, {});
    return true;
  });
  if (!deleted) return notFound("Recipe not found");
  return NextResponse.json({ ok: true });
}
