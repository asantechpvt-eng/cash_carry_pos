import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import { badRequest, isUuid, notFound, readJson } from "@/lib/api";
import { fetchCountDetail, parseQty } from "@/lib/inventory";
import { saveWarehouseCountLines, warehouseGate } from "@/lib/warehouse-server";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/warehouse/counts/[id] — the count with its lines. While
// the count is open, expected_qty is the LIVE ledger figure (so the
// screen can flag a large variance BEFORE anything is saved);
// once closed, the lines carry the close-time snapshot + variance.
export async function GET(_req: Request, { params }: Ctx) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const detail = await withTenant(session.tenantId, (client) =>
    fetchCountDetail(client, id),
  );
  if (!detail) return notFound("Stock count not found");
  return NextResponse.json(detail);
}

// PUT /api/warehouse/counts/[id] — save counted quantities:
//   { lines: [{ ingredientId, countedQty: number | null }] }
// null clears a line back to "not counted". Closed counts are
// frozen. Same semantics as the Inventory counts route.
export async function PUT(req: Request, { params }: Ctx) {
  const { session, denied } = await warehouseGate();
  if (denied) return denied;
  const { id } = await params;
  if (!isUuid(id)) return badRequest("Invalid count id");
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 500) {
    return badRequest("lines must be a non-empty array");
  }
  const parsed: { ingredientId: string; countedQty: number | null }[] = [];
  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] as Record<string, unknown>;
    if (!raw || typeof raw !== "object" || !isUuid(raw.ingredientId)) {
      return badRequest(`Line ${i + 1}: ingredientId is required`);
    }
    if (raw.countedQty === null || raw.countedQty === undefined) {
      parsed.push({ ingredientId: raw.ingredientId, countedQty: null });
      continue;
    }
    const qty = parseQty(raw.countedQty, { allowZero: true });
    if (qty === null) {
      return badRequest(`Line ${i + 1}: countedQty must be 0 or more (up to 3 decimals)`);
    }
    parsed.push({ ingredientId: raw.ingredientId, countedQty: qty });
  }
  const detail = await withTenant(session.tenantId, (client) =>
    saveWarehouseCountLines(client, session, id, parsed),
  );
  if (detail === null) return notFound("Stock count not found");
  if (detail === "closed") return badRequest("This stock count is closed and frozen");
  if (detail === "out_of_scope") {
    return badRequest("That ingredient is not part of this count's section — the save was refused");
  }
  return NextResponse.json(detail);
}
