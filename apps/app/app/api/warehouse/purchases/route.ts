import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, optInt, optString, readJson } from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  recordDirectPurchase,
  warehouseGate,
  type DirectPurchaseLineInput,
} from "@/lib/warehouse-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/warehouse/purchases — a DIRECT purchase (Train 36A):
// the goods that just arrived from a supplier, entered in one step.
//   { supplierId, branchId, billNo?, note?,
//     lines: [{ ingredientId, qtyBase, unitCostPaisa? }] }
// Quantities are BASE units; unitCostPaisa is the bill rate per one
// base unit (omitted = the ingredient's standing rate). The write
// is the existing PO store (017): a purchase order created
// 'ordered' and received in full in the same transaction, so the
// delivery lands in the ledger, the Suppliers view and (later) the
// Expenses AUTO lines exactly like a PO delivery. The ingredient's
// master rate is NOT changed — the PO/GRN precedent.
export async function POST(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.supplierId)) return badRequest("supplierId is required");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const billNo = optString(body.billNo, 100);
  if (billNo === undefined) return badRequest("billNo must be a string");
  const note = optString(body.note, 500);
  if (note === undefined) return badRequest("note must be a string");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
    return badRequest("lines must be a non-empty array (max 100)");
  }
  const lines: DirectPurchaseLineInput[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredientId is required`);
    }
    if (seen.has(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredient listed twice`);
    }
    seen.add(raw.ingredientId);
    const qty = parseQty(raw.qtyBase, {});
    if (qty === null) {
      return badRequest(`Line ${i + 1}: quantity must be above 0 (up to 3 decimals, in base units)`);
    }
    let unitCostPaisa: number | null = null;
    if (raw.unitCostPaisa !== undefined && raw.unitCostPaisa !== null) {
      const cost = optInt(raw.unitCostPaisa, -1, 0, 100_000_000);
      if (cost === null || cost < 0) {
        return badRequest(`Line ${i + 1}: unitCostPaisa must be a whole number, 0 or more`);
      }
      unitCostPaisa = cost;
    }
    lines.push({ ingredientId: raw.ingredientId, qtyBase: qty, unitCostPaisa });
  }
  try {
    const result = await withTenant(session.tenantId, (client) =>
      recordDirectPurchase(client, session, {
        supplierId: body.supplierId as string,
        branchId: body.branchId as string,
        billNo: billNo ?? null,
        note: note ?? null,
        lines,
      }),
    );
    if (!result.ok) return badRequest(result.error);
    return NextResponse.json(
      { purchaseOrder: result.purchaseOrder, receiptId: result.receiptId },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
