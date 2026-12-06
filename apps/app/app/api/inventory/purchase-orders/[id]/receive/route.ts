import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, optString, readJson } from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  inventoryGate,
  receivePurchaseOrder,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/inventory/purchase-orders/[id]/receive — the GRN action:
//   { lines: [{ poLineId, qtyBase }], note? }
// One delivery against the PO. Every quantity must be > 0 and no
// more than that line's remaining (ordered - received so far); an
// over-receipt is a plain 400 and NOTHING is written. On success, in
// one transaction: a goods_receipts row + its lines, one 'purchase'
// stock movement per line at the PO line's agreed cost into the PO's
// branch, and the PO status advances (partially_received, or
// received when every line is fully in). See lib/inventory-extras.ts.
export async function POST(req: Request, { params }: Ctx) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid purchase order id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  const note = body.note === undefined ? null : optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
    return badRequest("lines must be a non-empty array (max 100)");
  }
  const lines: { poLineId: string; qtyBase: number }[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.poLineId)) {
      return badRequest(`Line ${i + 1}: poLineId is required`);
    }
    if (seen.has(raw.poLineId)) {
      return badRequest(`Line ${i + 1}: purchase order line listed twice`);
    }
    seen.add(raw.poLineId);
    const qty = parseQty(raw.qtyBase, {});
    if (qty === null) {
      return badRequest(`Line ${i + 1}: received quantity must be above 0 (up to 3 decimals, in base units)`);
    }
    lines.push({ poLineId: raw.poLineId, qtyBase: qty });
  }
  try {
    const result = await withTenant(session.tenantId, (client) =>
      receivePurchaseOrder(client, session, id, lines, note),
    );
    if (!result.ok) return badRequest(result.error);
    return NextResponse.json(
      { purchaseOrder: result.po, receiptId: result.receiptId },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
