import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit, badRequest, isUuid, notFound } from "@/lib/api";
import {
  fetchPurchaseOrder,
  inventoryGate,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/purchase-orders/[id]/order — draft -> ordered.
// Receiving is only possible from ordered onward, so this is the
// point where a draft becomes a real order with the supplier.
export async function POST(_req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const head = await client.query(
        "SELECT status FROM purchase_orders WHERE id = $1",
        [id],
      );
      if (head.rowCount === 0) return "missing" as const;
      if (head.rows[0].status !== "draft") return "status" as const;
      await client.query(
        "UPDATE purchase_orders SET status = 'ordered', updated_at = now() WHERE id = $1",
        [id],
      );
      await audit(client, session, "inventory.po.order", "purchase_order", id, {});
      return fetchPurchaseOrder(client, id);
    });
    if (result === "missing") return notFound("Purchase order not found");
    if (result === "status") {
      return badRequest("Only a draft purchase order can be marked as ordered");
    }
    return NextResponse.json({ purchaseOrder: result });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
