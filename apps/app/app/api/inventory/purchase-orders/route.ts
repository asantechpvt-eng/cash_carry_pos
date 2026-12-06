import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  optInt,
  optString,
  readJson,
} from "@/lib/api";
import { parseQty } from "@/lib/inventory";
import {
  fetchPurchaseOrder,
  fetchPurchaseOrders,
  inventoryGate,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/inventory/purchase-orders — every PO with its lines and,
// per line, ordered vs received quantities (received is summed live
// from the goods-receipt lines — never a stored counter).
export async function GET() {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const orders = await withTenant(session.tenantId, (client) =>
    fetchPurchaseOrders(client),
  );
  return NextResponse.json({ purchaseOrders: orders });
}

// POST /api/inventory/purchase-orders — create a DRAFT PO:
//   { supplierId, branchId, expectedOn?, notes?,
//     lines: [{ ingredientId, qtyBase, unitCostPaisa }] }
// Quantities are BASE units; unitCostPaisa is the agreed price per
// one base unit (integer paisa). Nothing touches stock until a
// receive (GRN) is posted against the PO.
export async function POST(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.supplierId)) return badRequest("supplierId is required");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const expectedOn =
    body.expectedOn === undefined || body.expectedOn === null || body.expectedOn === ""
      ? null
      : body.expectedOn;
  if (expectedOn !== null && (typeof expectedOn !== "string" || !DATE_RE.test(expectedOn))) {
    return badRequest("expectedOn must be YYYY-MM-DD");
  }
  const notes = optString(body.notes, 1000);
  if (notes === undefined) return badRequest("notes must be a string");
  if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 100) {
    return badRequest("lines must be a non-empty array (max 100)");
  }
  const lines: { ingredientId: string; qtyBase: number; unitCostPaisa: number }[] = [];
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
    const cost = optInt(raw.unitCostPaisa, -1, 0, 100_000_000);
    if (cost === null || cost < 0) {
      return badRequest(`Line ${i + 1}: unitCostPaisa must be a whole number, 0 or more`);
    }
    lines.push({ ingredientId: raw.ingredientId, qtyBase: qty, unitCostPaisa: cost });
  }
  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const supplier = await client.query(
        "SELECT id FROM suppliers WHERE id = $1 AND is_active = true",
        [body.supplierId],
      );
      if (supplier.rowCount === 0) return "supplier" as const;
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [body.branchId],
      );
      if (branch.rowCount === 0) return "branch" as const;
      for (const l of lines) {
        const ing = await client.query(
          "SELECT id FROM ingredients WHERE id = $1 AND is_active = true",
          [l.ingredientId],
        );
        if (ing.rowCount === 0) return "ingredient" as const;
      }
      const head = await client.query(
        `INSERT INTO purchase_orders
           (tenant_id, supplier_id, branch_id, status, expected_on, notes, created_by)
         VALUES ($1,$2,$3,'draft',$4,$5,$6) RETURNING id`,
        [session.tenantId, body.supplierId, body.branchId, expectedOn, notes, session.userId],
      );
      const poId = head.rows[0].id as string;
      for (const l of lines) {
        await client.query(
          `INSERT INTO purchase_order_lines
             (tenant_id, po_id, ingredient_id, qty_base, unit_cost_paisa)
           VALUES ($1,$2,$3,$4,$5)`,
          [session.tenantId, poId, l.ingredientId, l.qtyBase, l.unitCostPaisa],
        );
      }
      await audit(client, session, "inventory.po.create", "purchase_order", poId, {
        supplier_id: body.supplierId,
        branch_id: body.branchId,
        lines: lines.length,
      });
      return poId;
    });
    if (result === "supplier") return badRequest("Supplier not found (or inactive)");
    if (result === "branch") return badRequest("Branch not found (or inactive)");
    if (result === "ingredient") return badRequest("An ingredient was not found (or is inactive)");
    const po = await withTenant(session.tenantId, (client) =>
      fetchPurchaseOrder(client, result),
    );
    return NextResponse.json({ purchaseOrder: po }, { status: 201 });
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
