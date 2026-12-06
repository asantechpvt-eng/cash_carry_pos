import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound } from "@/lib/api";
import {
  fetchPurchaseOrder,
  inventoryGate,
} from "@/lib/inventory-extras";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/inventory/purchase-orders/[id] — one PO with per-line
// ordered vs received quantities and its receipt history.
export async function GET(_req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  const data = await withTenant(session.tenantId, async (client) => {
    const po = await fetchPurchaseOrder(client, id);
    if (!po) return null;
    const receipts = await client.query(
      `SELECT gr.*, u.full_name AS created_by_name,
              COALESCE((
                SELECT jsonb_agg(
                         jsonb_build_object(
                           'id', gl.id,
                           'po_line_id', gl.po_line_id,
                           'ingredient_name', i.name,
                           'unit', i.unit,
                           'qty_base', gl.qty_base)
                         ORDER BY i.name)
                  FROM goods_receipt_lines gl
                  JOIN purchase_order_lines pl ON pl.id = gl.po_line_id
                  JOIN ingredients i ON i.id = pl.ingredient_id
                 WHERE gl.receipt_id = gr.id
              ), '[]'::jsonb) AS lines
         FROM goods_receipts gr
         JOIN users u ON u.id = gr.created_by
        WHERE gr.po_id = $1
        ORDER BY gr.created_at DESC`,
      [id],
    );
    return {
      po,
      receipts: receipts.rows.map((r) => ({
        ...r,
        lines: ((r.lines as Record<string, unknown>[]) ?? []).map((l) => ({
          ...l,
          qty_base: Number(l.qty_base ?? 0),
        })),
      })),
    };
  });
  if (!data) return notFound("Purchase order not found");
  return NextResponse.json({ purchaseOrder: data.po, receipts: data.receipts });
}
