import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, readJson, reqString } from "@/lib/api";
import { parseQty, qtyNum } from "@/lib/inventory";
import { recordWastage, warehouseGate } from "@/lib/warehouse-server";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/warehouse/wastage — record spoiled / damaged stock:
//   { branchId, ingredientId, qtyBase, reason }
// qtyBase is a POSITIVE quantity in base units; the movement is
// written negative (kind 'wastage') at the ingredient's standing
// rate through recordManualMovement — the same writer and shape as
// the manual-movement route, including its mandatory reason. The
// purchaser may record wastage here (the warehouse is his floor);
// /api/inventory/movements keeps its owner/supervisor gate.
export async function POST(req: Request) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  if (!isUuid(body.ingredientId)) return badRequest("ingredientId is required");
  const qty = parseQty(body.qtyBase, {});
  if (qty === null) {
    return badRequest("qtyBase must be above 0 (up to 3 decimals, in base units)");
  }
  const reason = reqString(body.reason, 500);
  if (!reason) return badRequest("A reason is required for wastage");
  try {
    const row = await withTenant(session.tenantId, (client) =>
      recordWastage(client, session, {
        branchId: body.branchId as string,
        ingredientId: body.ingredientId as string,
        qtyBase: qty,
        reason,
      }),
    );
    if (!row) return badRequest("Ingredient not found (or inactive)");
    return NextResponse.json(
      { movement: { ...row, qty_delta: qtyNum(row.qty_delta) } },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
