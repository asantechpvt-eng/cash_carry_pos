import { NextResponse } from "next/server";
import { withTenant } from "@asantech/db";
import {
  audit,
  badRequest,
  isUuid,
  notFound,
  optInt,
  optString,
  readJson,
} from "@/lib/api";
import { parseQty, stockOf } from "@/lib/inventory";
import { milliPaisaToBasePaisa } from "@/lib/inventory-custom";
import {
  inventoryGate,
  receivePurchaseOrder,
} from "@/lib/inventory-extras";
import { pgErrorResponse } from "@/lib/pg-errors";

// POST /api/inventory/quick-purchase — the Ingredients list's
// "+ Purchase" action (Ease Pack, Oct 21, 2026): stock in, in ONE
// step, for ONE ingredient:
//   { ingredientId, branchId, qtyBase, costRateMilliPaisa,
//     updateStandingRate?, supplierId?, billNo? }
//
// Quantities are BASE units and the rate is the EXACT milli-paisa
// rate per base unit — the client converts whatever unit the owner
// typed in (packs, kg, g) before sending, exactly like the rates
// editor and the PO form convert theirs.
//
// NOT a new store and NOT a new writer: this is the born-received
// purchase-order shape the Warehouse screen proved — a PO born
// 'ordered' with one line at the entered cost, received in full in
// the SAME transaction through receivePurchaseOrder() (the one GRN
// writer), so the delivery lands in the PO/GRN store, the supplier's
// history and the stock-in figures exactly like a PO-tab purchase.
// The only addition is the optional standing-rate update, written
// through the same two columns (cost_rate_milli_paisa + its paisa
// shadow) the ingredient PUT writes, in the same transaction — the
// owner who types today's chicken rate on the purchase that ARRIVED
// at that rate should not have to type it twice.
export async function POST(req: Request) {
  const { session, denied } = await inventoryGate();
  if (denied) return denied;
  const body = await readJson(req);
  if (!body) return badRequest("Invalid JSON body");
  if (!isUuid(body.ingredientId)) return badRequest("ingredientId is required");
  if (!isUuid(body.branchId)) return badRequest("branchId is required");
  const qtyBase = parseQty(body.qtyBase, {});
  if (qtyBase === null) {
    return badRequest("Quantity must be above 0 (up to 3 decimals, in base units)");
  }
  const rateMilli = optInt(body.costRateMilliPaisa, -1, 0, 100_000_000_000);
  if (rateMilli === null || rateMilli < 0) {
    return badRequest("costRateMilliPaisa must be a whole number, 0 or more");
  }
  const updateStandingRate = body.updateStandingRate === true;
  const supplierId =
    body.supplierId === undefined || body.supplierId === null || body.supplierId === ""
      ? null
      : body.supplierId;
  if (supplierId !== null && !isUuid(supplierId)) {
    return badRequest("supplierId must be a supplier id or empty");
  }
  const billNo = body.billNo === undefined ? null : optString(body.billNo, 100);
  if (billNo === undefined) return badRequest("billNo must be a string");

  try {
    const result = await withTenant(session.tenantId, async (client) => {
      const ingRes = await client.query<{
        id: string;
        name: string;
        unit: string;
        supplier_id: string | null;
        cost_rate_milli_paisa: string | number;
      }>(
        `SELECT id, name, unit, supplier_id, cost_rate_milli_paisa
           FROM ingredients WHERE id = $1 AND is_active = true`,
        [body.ingredientId],
      );
      const ing = ingRes.rows[0];
      if (!ing) return { kind: "ingredient" } as const;
      // Supplier: the one picked in the dialog, else the ingredient's
      // usual vendor. A PO cannot exist without a supplier (017 FK),
      // exactly as the PO tab already insists.
      const effectiveSupplierId = supplierId ?? ing.supplier_id;
      if (!effectiveSupplierId) return { kind: "supplier-missing" } as const;
      const supplier = await client.query(
        "SELECT id FROM suppliers WHERE id = $1 AND is_active = true",
        [effectiveSupplierId],
      );
      if (supplier.rowCount === 0) return { kind: "supplier" } as const;
      const branch = await client.query(
        "SELECT id FROM branches WHERE id = $1 AND is_active = true",
        [body.branchId],
      );
      if (branch.rowCount === 0) return { kind: "branch" } as const;

      // The standing-rate update (owner's option, ticked by default
      // in the dialog when the typed rate differs): the SAME write
      // the ingredient PUT performs — milli + shadow together, under
      // the same audit action — inside this transaction, so the
      // purchase and the new rate land together or not at all.
      const standingMilli = Number(ing.cost_rate_milli_paisa ?? 0);
      const rateUpdated = updateStandingRate && rateMilli !== standingMilli;
      if (rateUpdated) {
        await client.query(
          `UPDATE ingredients
              SET cost_rate_milli_paisa = $2, cost_per_unit_paisa = $3,
                  updated_at = now()
            WHERE id = $1`,
          [ing.id, rateMilli, milliPaisaToBasePaisa(rateMilli)],
        );
        await audit(client, session, "inventory.ingredient.update", "ingredient", ing.id, {
          cost_rate_milli_paisa: rateMilli,
          cost_per_unit_paisa: milliPaisaToBasePaisa(rateMilli),
          via: "quick_purchase",
        });
      }

      // Born-'ordered' PO with the single line at the entered cost
      // (the PO line carries the integer-paisa shadow, as every PO
      // line does), then the standard full receive.
      const note = billNo ? `Quick purchase · Bill no: ${billNo}` : "Quick purchase";
      const head = await client.query(
        `INSERT INTO purchase_orders
           (tenant_id, supplier_id, branch_id, status, expected_on, notes, created_by)
         VALUES ($1,$2,$3,'ordered',NULL,$4,$5) RETURNING id`,
        [session.tenantId, effectiveSupplierId, body.branchId, note, session.userId],
      );
      const poId = head.rows[0].id as string;
      const unitCostPaisa = milliPaisaToBasePaisa(rateMilli);
      const line = await client.query(
        `INSERT INTO purchase_order_lines
           (tenant_id, po_id, ingredient_id, qty_base, unit_cost_paisa)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [session.tenantId, poId, ing.id, qtyBase, unitCostPaisa],
      );
      const received = await receivePurchaseOrder(
        client,
        session,
        poId,
        [{ poLineId: line.rows[0].id as string, qtyBase }],
        billNo ? `Bill no: ${billNo}` : "Quick purchase",
      );
      if (!received.ok) {
        // Everything above was validated in this transaction, so a
        // refusal is a genuine surprise — throw so withTenant rolls
        // the whole purchase (and any rate update) back.
        throw new Error(received.error);
      }
      await audit(client, session, "inventory.quick_purchase", "purchase_order", poId, {
        ingredient_id: ing.id,
        branch_id: body.branchId,
        supplier_id: effectiveSupplierId,
        qty_base: qtyBase,
        cost_rate_milli_paisa: rateMilli,
        standing_rate_updated: rateUpdated,
        bill_no: billNo,
        total_paisa: received.po.total_received_paisa,
      });
      const stockQty = await stockOf(client, body.branchId as string, ing.id);
      return {
        kind: "ok",
        po: received.po,
        receiptId: received.receiptId,
        stockQty,
        rateUpdated,
      } as const;
    });
    if (result.kind === "ingredient") return notFound("Ingredient not found (or inactive)");
    if (result.kind === "supplier-missing") {
      return badRequest(
        "Pick a supplier for this purchase — or set the ingredient's usual vendor in its Edit form",
      );
    }
    if (result.kind === "supplier") return badRequest("Supplier not found (or inactive)");
    if (result.kind === "branch") return badRequest("Branch not found (or inactive)");
    return NextResponse.json(
      {
        purchaseOrder: result.po,
        receiptId: result.receiptId,
        stock_qty: result.stockQty,
        standing_rate_updated: result.rateUpdated,
      },
      { status: 201 },
    );
  } catch (err) {
    const mapped = pgErrorResponse(err);
    if (mapped) return mapped;
    throw err;
  }
}
