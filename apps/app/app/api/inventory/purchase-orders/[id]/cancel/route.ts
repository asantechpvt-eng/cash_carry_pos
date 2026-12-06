import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { audit, badRequest, isUuid, notFound } from "@/lib/api";
import {
  fetchPurchaseOrder,
  inventoryGate,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/purchase-orders/[id]/cancel — cancel from
// draft or ordered ONLY. A PO that has received anything can never
// be cancelled: its receipts already wrote ledger movements, and
// history is never rewritten — the plain answer says so.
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
      const status = head.rows[0].status as string;
      if (status === "cancelled") return "already" as const;
      if (status !== "draft" && status !== "ordered") return "received" as const;
      const receipts = await client.query(
        "SELECT 1 FROM goods_receipts WHERE po_id = $1 LIMIT 1",
        [id],
      );
      if (receipts.rowCount) return "received" as const;
      await client.query(
        "UPDATE purchase_orders SET status = 'cancelled', updated_at = now() WHERE id = $1",
        [id],
      );
      await audit(client, session, "inventory.po.cancel", "purchase_order", id, {
        from_status: status,
      });
      return fetchPurchaseOrder(client, id);
    });
    if (result === "missing") return notFound("Purchase order not found");
    if (result === "already") return badRequest("This purchase order is already cancelled");
    if (result === "received") {
      return badRequest(
        "This purchase order already has received stock, so it cannot be cancelled — received stock stays in the ledger",
      );
    }
    return NextResponse.json({ purchaseOrder: result });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
