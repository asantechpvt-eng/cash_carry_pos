// Inventory extras (017) — suppliers, purchase orders + goods
// receipts (GRN), branch transfers, production / batching.
//
// Same standing rules as lib/inventory.ts:
//   * THE LEDGER IS THE TRUTH. Every stock effect below is a
//     stock_movements row (purchase / transfer_out / transfer_in /
//     production_out / production_in). No balance is ever stored.
//   * Money is integer paisa per BASE unit; quantities are base units.
//   * Each flow validates EVERYTHING before writing ANYTHING inside
//     its withTenant transaction, so a rejected request (over-receipt,
//     short source stock, short production input) writes nothing —
//     and the transaction is the second line of defence.
//   * COGS isolation: cogsReport() in lib/inventory.ts sums ONLY
//     kind IN ('deduction','reversal') — a whitelist — so purchase,
//     transfer and production movements can never enter food cost.
//
// Cost-basis choices (also documented in 017):
//   * GRN receipt: the PO line's agreed unit_cost_paisa — the price
//     actually paid for this delivery, exactly like a manual purchase
//     movement that carries an explicit cost.
//   * Transfer: the ingredient's standing rate. That is the same
//     basis fetchStockLevels() values branch stock at today
//     (stock_value_paisa = SUM(qty) x standing rate), so a transfer is
//     value-neutral in total and neither branch's stock value jumps
//     because stock moved. (A per-branch weighted-average basis would
//     need a new valuation rule for the whole module; not introduced
//     silently here.)
//   * Production: inputs are consumed at their standing rate (the
//     same snapshot rule deduction uses). The output is costed from
//     the inputs' exact milli-paisa total (productionOutputCosting
//     in lib/inventory-custom.ts): the production_in movement's
//     value_paisa IS the batch's total input cost, so a batch
//     conserves value exactly in the ledger. (Pre-audit-fix the
//     output unit cost was rounded to integer paisa first and the
//     movement valued at qty × that rounded rate, which dropped
//     the sub-paisa remainder per batch.)
//
// Since 070 the "standing rate" above is the EXACT milli-paisa rate
// (ingredients.cost_rate_milli_paisa): movement VALUES are computed
// from it (round(|qty| x milli / 1000), the one rounding), while the
// unit_cost_paisa stamped on movements / transfer lines stays the
// integer-paisa shadow (round(milli / 1000)) those columns have
// always carried.
import type { PoolClient } from "pg";
import type { NextResponse } from "next/server";
import {
  audit,
  requireFeature,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import {
  movementValuePaisa,
  movementValuePaisaFromMilli,
  qtyNum,
  stockOf,
} from "@/lib/inventory";
import { tenantBusinessType } from "@/lib/features";
import { productionOutputCosting, productionOutputRateUpdate } from "@/lib/inventory-custom";

/**
 * The inventory gate, exactly as on every existing inventory route:
 * session, then owner/supervisor role, then the "inventory" feature.
 * Returns the session, or the denial response to return as-is.
 */
export async function inventoryGate(): Promise<
  { session: SessionClaims; denied: null } | { session: null; denied: NextResponse }
> {
  const session = await requireSession();
  if (!session) return { session: null, denied: unauthorized() };
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return { session: null, denied: roleDenied };
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return { session: null, denied: featureDenied };
  return { session, denied: null };
}

/**
 * The suppliers LIST read gate — the one deliberate carve-out from
 * the inventory gate (audit fix, Oct 2026). Suppliers are tenant
 * master data, not restaurant inventory: the retail GRN wizard
 * (app/retail/stock/receive) reads GET /api/inventory/suppliers to
 * name who a delivery came from, and a retail tenant's "inventory"
 * feature is forced off by the business-type gate — so the read
 * keeps the session + manager-role checks and applies the
 * inventory feature check only to non-retail tenants (for whom it
 * is exactly inventoryGate). Supplier WRITES (POST/PUT/DELETE)
 * stay on inventoryGate: the retail suite has no supplier-write
 * surface.
 */
export async function suppliersReadGate(): Promise<
  { session: SessionClaims; denied: null } | { session: null; denied: NextResponse }
> {
  const session = await requireSession();
  if (!session) return { session: null, denied: unauthorized() };
  const roleDenied = await requireRole(session, ["owner", "supervisor"]);
  if (roleDenied) return { session: null, denied: roleDenied };
  if ((await tenantBusinessType(session.tenantId)) !== "retail") {
    const featureDenied = await requireFeature(session, "inventory");
    if (featureDenied) return { session: null, denied: featureDenied };
  }
  return { session, denied: null };
}

/**
 * The supplier-CREATE gate (owner order, Oct 22, 2026): the
 * purchaser may ADD a supplier from inside a purchase form — the
 * "+ New supplier…" inline create — but supplier EDIT and DELETE
 * stay owner/supervisor (the [id] route keeps inventoryGate, as do
 * the supplier reads). Create only: session, then
 * owner/supervisor/purchaser role, then the "inventory" feature.
 */
export async function supplierCreateGate(): Promise<
  { session: SessionClaims; denied: null } | { session: null; denied: NextResponse }
> {
  const session = await requireSession();
  if (!session) return { session: null, denied: unauthorized() };
  const roleDenied = await requireRole(session, ["owner", "supervisor", "purchaser"]);
  if (roleDenied) return { session: null, denied: roleDenied };
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return { session: null, denied: featureDenied };
  return { session, denied: null };
}

// ---------------------------------------------------------------------------
// Purchase orders — read model (header + lines with received-so-far)
// ---------------------------------------------------------------------------
export interface PoLineView {
  id: string;
  ingredient_id: string;
  ingredient_name: string;
  unit: string;
  qty_ordered: number;
  qty_received: number;
  qty_remaining: number;
  unit_cost_paisa: number;
}

const PO_LIST_SQL = `
  SELECT po.*, s.name AS supplier_name, b.name AS branch_name,
         COALESCE((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', l.id,
                      'ingredient_id', l.ingredient_id,
                      'ingredient_name', i.name,
                      'unit', i.unit,
                      'qty_ordered', l.qty_base,
                      'qty_received', COALESCE((
                        SELECT SUM(gl.qty_base) FROM goods_receipt_lines gl
                         WHERE gl.po_line_id = l.id), 0),
                      'unit_cost_paisa', l.unit_cost_paisa)
                    ORDER BY i.name)
             FROM purchase_order_lines l
             JOIN ingredients i ON i.id = l.ingredient_id
            WHERE l.po_id = po.id
         ), '[]'::jsonb) AS lines
    FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN branches b ON b.id = po.branch_id`;

export function presentPo(row: Record<string, unknown>) {
  const lines = ((row.lines as Record<string, unknown>[]) ?? []).map((l) => {
    const ordered = qtyNum(l.qty_ordered);
    const received = qtyNum(l.qty_received);
    return {
      id: l.id as string,
      ingredient_id: l.ingredient_id as string,
      ingredient_name: l.ingredient_name as string,
      unit: l.unit as string,
      qty_ordered: ordered,
      qty_received: received,
      qty_remaining: Math.round((ordered - received) * 1000) / 1000,
      unit_cost_paisa: Number(l.unit_cost_paisa ?? 0),
    } as PoLineView;
  });
  const { lines: _raw, ...head } = row;
  return {
    ...head,
    expected_on: row.expected_on
      ? new Date(row.expected_on as string).toISOString().slice(0, 10)
      : null,
    lines,
    total_ordered_paisa: lines.reduce(
      (a, l) => a + Math.round(l.qty_ordered * l.unit_cost_paisa),
      0,
    ),
    total_received_paisa: lines.reduce(
      (a, l) => a + Math.round(l.qty_received * l.unit_cost_paisa),
      0,
    ),
    lines_fully_received: lines.filter((l) => l.qty_remaining <= 0).length,
    lines_total: lines.length,
  };
}

export async function fetchPurchaseOrders(client: PoolClient) {
  const res = await client.query(`${PO_LIST_SQL} ORDER BY po.created_at DESC LIMIT 200`);
  return res.rows.map(presentPo);
}

export async function fetchPurchaseOrder(client: PoolClient, poId: string) {
  const res = await client.query(`${PO_LIST_SQL} WHERE po.id = $1`, [poId]);
  return res.rows[0] ? presentPo(res.rows[0]) : null;
}

/** Received-so-far per PO line, straight from the GRN lines. */
async function receivedByLine(
  client: PoolClient,
  poId: string,
): Promise<Map<string, number>> {
  const res = await client.query<{ po_line_id: string; qty: string }>(
    `SELECT gl.po_line_id, COALESCE(SUM(gl.qty_base), 0) AS qty
       FROM goods_receipt_lines gl
       JOIN goods_receipts gr ON gr.id = gl.receipt_id
      WHERE gr.po_id = $1
      GROUP BY gl.po_line_id`,
    [poId],
  );
  return new Map(res.rows.map((r) => [r.po_line_id, qtyNum(r.qty)]));
}

// ---------------------------------------------------------------------------
// GRN — receive against a PO, in ONE transaction.
// Validates fully before writing: every line must belong to the PO,
// qty > 0 and qty <= remaining. On success: goods_receipts + lines,
// one 'purchase' movement per line at the PO line's cost into the
// PO's branch, and the PO status advances (any receipt ->
// partially_received; every line fully received -> received).
// ---------------------------------------------------------------------------
export type ReceiveResult =
  | { ok: true; receiptId: string; po: ReturnType<typeof presentPo> }
  | { ok: false; error: string };

export async function receivePurchaseOrder(
  client: PoolClient,
  session: SessionClaims,
  poId: string,
  lines: { poLineId: string; qtyBase: number }[],
  note: string | null,
): Promise<ReceiveResult> {
  const head = await client.query(
    "SELECT * FROM purchase_orders WHERE id = $1",
    [poId],
  );
  const po = head.rows[0];
  if (!po) return { ok: false, error: "Purchase order not found" };
  if (po.status === "cancelled") {
    return { ok: false, error: "This purchase order is cancelled — it cannot receive stock" };
  }
  if (po.status === "received") {
    return { ok: false, error: "This purchase order is already fully received" };
  }
  if (po.status === "draft") {
    return { ok: false, error: "Mark this purchase order as ordered before receiving stock against it" };
  }

  const poLines = await client.query(
    `SELECT l.*, i.name AS ingredient_name
       FROM purchase_order_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.po_id = $1`,
    [poId],
  );
  const byId = new Map(poLines.rows.map((l) => [l.id as string, l]));
  const received = await receivedByLine(client, poId);

  // ---- validate everything before writing anything ----
  for (const line of lines) {
    const pl = byId.get(line.poLineId);
    if (!pl) return { ok: false, error: "A received line does not belong to this purchase order" };
    const remaining =
      Math.round((qtyNum(pl.qty_base) - (received.get(line.poLineId) ?? 0)) * 1000) / 1000;
    if (line.qtyBase > remaining) {
      return {
        ok: false,
        error: `Too much received for ${pl.ingredient_name}: ordered ${qtyNum(pl.qty_base)}, already received ${received.get(line.poLineId) ?? 0}, so at most ${remaining} can be received now — nothing was saved`,
      };
    }
  }

  // ---- write: receipt, its lines, and the ledger movements ----
  const receipt = await client.query(
    `INSERT INTO goods_receipts (tenant_id, po_id, branch_id, note, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [session.tenantId, poId, po.branch_id, note, session.userId],
  );
  const receiptId = receipt.rows[0].id as string;
  for (const line of lines) {
    const pl = byId.get(line.poLineId)!;
    await client.query(
      `INSERT INTO goods_receipt_lines (tenant_id, receipt_id, po_line_id, qty_base)
       VALUES ($1,$2,$3,$4)`,
      [session.tenantId, receiptId, line.poLineId, line.qtyBase],
    );
    const cost = Number(pl.unit_cost_paisa);
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, branch_id, ingredient_id, kind, qty_delta,
          unit_cost_paisa, value_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,'purchase',$4,$5,$6,'purchase_order',$7,$8,$9)`,
      [
        session.tenantId,
        po.branch_id,
        pl.ingredient_id,
        line.qtyBase,
        cost,
        movementValuePaisa(line.qtyBase, cost),
        poId,
        note ?? "Received against purchase order",
        session.userId,
      ],
    );
    received.set(
      line.poLineId,
      Math.round(((received.get(line.poLineId) ?? 0) + line.qtyBase) * 1000) / 1000,
    );
  }
  const allReceived = poLines.rows.every(
    (l) => (received.get(l.id as string) ?? 0) >= qtyNum(l.qty_base),
  );
  const newStatus = allReceived ? "received" : "partially_received";
  await client.query(
    "UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1",
    [poId, newStatus],
  );
  await audit(client, session, "inventory.po.receive", "purchase_order", poId, {
    receipt_id: receiptId,
    branch_id: po.branch_id,
    lines: lines.length,
    status: newStatus,
  });
  const updated = await fetchPurchaseOrder(client, poId);
  return { ok: true, receiptId, po: updated! };
}

// ---------------------------------------------------------------------------
// Branch transfers — executed atomically at creation.
// Per line the SOURCE branch must actually hold the stock (the ledger
// sum); negative stock is NOT allowed here (unlike a manual
// adjustment, a transfer of stock you do not have is always a data
// error). Writes the transfer row + lines and the paired movements:
// transfer_out (-qty, source) / transfer_in (+qty, destination),
// both at the same snapshot cost, both ref'ing the transfer id.
// ---------------------------------------------------------------------------
export type TransferResult =
  | { ok: true; transfer: Record<string, unknown> }
  | { ok: false; error: string };

export async function createBranchTransfer(
  client: PoolClient,
  session: SessionClaims,
  args: {
    fromBranchId: string;
    toBranchId: string;
    lines: { ingredientId: string; qtyBase: number }[];
    note: string | null;
  },
): Promise<TransferResult> {
  // ---- validate everything before writing anything ----
  const validated: {
    ingredientId: string; name: string; qty: number; cost: number; milli: number;
  }[] = [];
  for (const line of args.lines) {
    const ing = await client.query<{
      name: string; unit: string;
      cost_per_unit_paisa: number; cost_rate_milli_paisa: string | number;
    }>(
      "SELECT name, unit, cost_per_unit_paisa, cost_rate_milli_paisa FROM ingredients WHERE id = $1 AND is_active = true",
      [line.ingredientId],
    );
    if (!ing.rows[0]) {
      return { ok: false, error: "An ingredient was not found (or is inactive) — nothing was transferred" };
    }
    const available = await stockOf(client, args.fromBranchId, line.ingredientId);
    if (available < line.qtyBase) {
      return {
        ok: false,
        error: `Not enough ${ing.rows[0].name} in the source branch: it holds ${available} (base units) and the transfer asks for ${line.qtyBase} — nothing was transferred`,
      };
    }
    validated.push({
      ingredientId: line.ingredientId,
      name: ing.rows[0].name,
      qty: line.qtyBase,
      // cost stamps the integer columns (transfer line + movements);
      // milli prices their values exactly (070).
      cost: ing.rows[0].cost_per_unit_paisa,
      milli: Number(ing.rows[0].cost_rate_milli_paisa ?? 0),
    });
  }

  // ---- write: header, lines, paired ledger movements ----
  const head = await client.query(
    `INSERT INTO branch_transfers
       (tenant_id, from_branch_id, to_branch_id, status, note, created_by)
     VALUES ($1,$2,$3,'completed',$4,$5) RETURNING id`,
    [session.tenantId, args.fromBranchId, args.toBranchId, args.note, session.userId],
  );
  const transferId = head.rows[0].id as string;
  for (const line of validated) {
    await client.query(
      `INSERT INTO branch_transfer_lines
         (tenant_id, transfer_id, ingredient_id, qty_base, unit_cost_paisa)
       VALUES ($1,$2,$3,$4,$5)`,
      [session.tenantId, transferId, line.ingredientId, line.qty, line.cost],
    );
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, branch_id, ingredient_id, kind, qty_delta,
          unit_cost_paisa, value_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,'transfer_out',$4,$5,$6,'branch_transfer',$7,$8,$9)`,
      [
        session.tenantId, args.fromBranchId, line.ingredientId, -line.qty,
        line.cost, movementValuePaisaFromMilli(-line.qty, line.milli), transferId,
        args.note ?? "Branch transfer out", session.userId,
      ],
    );
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, branch_id, ingredient_id, kind, qty_delta,
          unit_cost_paisa, value_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,'transfer_in',$4,$5,$6,'branch_transfer',$7,$8,$9)`,
      [
        session.tenantId, args.toBranchId, line.ingredientId, line.qty,
        line.cost, movementValuePaisaFromMilli(line.qty, line.milli), transferId,
        args.note ?? "Branch transfer in", session.userId,
      ],
    );
  }
  await audit(client, session, "inventory.transfer.create", "branch_transfer", transferId, {
    from_branch_id: args.fromBranchId,
    to_branch_id: args.toBranchId,
    lines: validated.length,
  });
  const full = await fetchBranchTransfer(client, transferId);
  return { ok: true, transfer: full! };
}

const TRANSFER_SQL = `
  SELECT t.*, fb.name AS from_branch_name, tb.name AS to_branch_name,
         u.full_name AS created_by_name,
         COALESCE((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', l.id,
                      'ingredient_id', l.ingredient_id,
                      'ingredient_name', i.name,
                      'unit', i.unit,
                      'qty_base', l.qty_base,
                      'unit_cost_paisa', l.unit_cost_paisa)
                    ORDER BY i.name)
             FROM branch_transfer_lines l
             JOIN ingredients i ON i.id = l.ingredient_id
            WHERE l.transfer_id = t.id
         ), '[]'::jsonb) AS lines
    FROM branch_transfers t
    JOIN branches fb ON fb.id = t.from_branch_id
    JOIN branches tb ON tb.id = t.to_branch_id
    JOIN users u ON u.id = t.created_by`;

export function presentTransfer(row: Record<string, unknown>) {
  const lines = ((row.lines as Record<string, unknown>[]) ?? []).map((l) => ({
    ...l,
    qty_base: qtyNum(l.qty_base),
    unit_cost_paisa: Number(l.unit_cost_paisa ?? 0),
  }));
  return { ...row, lines };
}

export async function fetchBranchTransfers(client: PoolClient) {
  const res = await client.query(`${TRANSFER_SQL} ORDER BY t.created_at DESC LIMIT 200`);
  return res.rows.map(presentTransfer);
}

export async function fetchBranchTransfer(client: PoolClient, id: string) {
  const res = await client.query(`${TRANSFER_SQL} WHERE t.id = $1`, [id]);
  return res.rows[0] ? presentTransfer(res.rows[0]) : null;
}

// ---------------------------------------------------------------------------
// Production — recipes (header + lines) and runs.
// A run validates EVERY input's branch stock before writing anything,
// then: production_out per input (at its standing cost), the output
// valued from the actual consumed input cost:
//   total_input_cost_paisa = SUM(round(need x input_cost))  [per line,
//                            the ledger's own value rounding]
//   output_qty             = recipe.output_qty_base x batches
//   output value           = the batch's total input cost, costed
//                            from the inputs' exact milli-paisa
//                            rates (productionOutputCosting) — the
//                            batch conserves value exactly
// and one production_in movement at that total cost.
// ---------------------------------------------------------------------------
export const PRODUCTION_RECIPE_SQL = `
  SELECT pr.*, oi.name AS output_ingredient_name, oi.unit AS output_unit,
         COALESCE((
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'id', l.id,
                      'ingredient_id', l.ingredient_id,
                      'ingredient_name', i.name,
                      'unit', i.unit,
                      'qty_base', l.qty_base)
                    ORDER BY i.name)
             FROM production_recipe_lines l
             JOIN ingredients i ON i.id = l.ingredient_id
            WHERE l.recipe_id = pr.id
         ), '[]'::jsonb) AS lines
    FROM production_recipes pr
    JOIN ingredients oi ON oi.id = pr.output_ingredient_id`;

export function presentProductionRecipe(row: Record<string, unknown>) {
  const lines = ((row.lines as Record<string, unknown>[]) ?? []).map((l) => ({
    ...l,
    qty_base: qtyNum(l.qty_base),
  }));
  return { ...row, output_qty_base: qtyNum(row.output_qty_base), lines };
}

export async function fetchProductionRecipes(client: PoolClient) {
  const res = await client.query(
    `${PRODUCTION_RECIPE_SQL} ORDER BY pr.is_active DESC, pr.name`,
  );
  return res.rows.map(presentProductionRecipe);
}

export type ProductionRunResult =
  | { ok: true; run: Record<string, unknown> }
  | { ok: false; error: string };

export async function runProduction(
  client: PoolClient,
  session: SessionClaims,
  args: { recipeId: string; branchId: string; batches: number },
): Promise<ProductionRunResult> {
  const recipeRes = await client.query(
    "SELECT * FROM production_recipes WHERE id = $1 AND is_active = true",
    [args.recipeId],
  );
  const recipe = recipeRes.rows[0];
  if (!recipe) return { ok: false, error: "Production recipe not found (or inactive)" };
  const linesRes = await client.query(
    `SELECT l.ingredient_id, l.qty_base, i.name AS ingredient_name,
            i.cost_per_unit_paisa, i.cost_rate_milli_paisa
       FROM production_recipe_lines l
       JOIN ingredients i ON i.id = l.ingredient_id
      WHERE l.recipe_id = $1
      ORDER BY i.name`,
    [args.recipeId],
  );
  if (linesRes.rows.length === 0) {
    return { ok: false, error: "This production recipe has no input lines — add what one batch uses first" };
  }

  // ---- validate every input's stock before writing anything ----
  const needs = linesRes.rows.map((l) => ({
    ingredientId: l.ingredient_id as string,
    name: l.ingredient_name as string,
    need: Math.round(qtyNum(l.qty_base) * args.batches * 1000) / 1000,
    // cost stamps the movement's integer column; milli prices it (070).
    cost: l.cost_per_unit_paisa as number,
    milli: Number(l.cost_rate_milli_paisa ?? 0),
  }));
  for (const n of needs) {
    const available = await stockOf(client, args.branchId, n.ingredientId);
    if (available < n.need) {
      return {
        ok: false,
        error: `Not enough ${n.name} in this branch for ${args.batches} batch(es): it holds ${available} (base units) and the run needs ${n.need} — nothing was made`,
      };
    }
  }

  // ---- cost the run from the actual inputs consumed ----
  // Audit fix (Oct 2026): the output is costed from the inputs'
  // EXACT milli-paisa total (productionOutputCosting, the pure
  // helper in lib/inventory-custom.ts) — the production_in value
  // is the batch's total input cost carried whole, so in == out
  // exactly. The old rule (unit cost rounded to integer paisa,
  // then value = qty × that) dropped the remainder: a 400 g →
  // 300 g batch at Rs 49/g carried 19,600 in and 19,500 out.
  const outputQty =
    Math.round(qtyNum(recipe.output_qty_base) * args.batches * 1000) / 1000;
  const costing = productionOutputCosting(
    needs.map((n) => ({ need: n.need, milli: n.milli })),
    outputQty,
  );
  const totalInputCostPaisa = costing.totalInputCostPaisa;
  const outputUnitCost = costing.outputUnitCostPaisa;

  const run = await client.query(
    `INSERT INTO production_runs
       (tenant_id, recipe_id, branch_id, batches, output_qty_base,
        unit_cost_paisa, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [
      session.tenantId, args.recipeId, args.branchId, args.batches,
      outputQty, outputUnitCost, session.userId,
    ],
  );
  const runRow = run.rows[0];
  for (const n of needs) {
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, branch_id, ingredient_id, kind, qty_delta,
          unit_cost_paisa, value_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,'production_out',$4,$5,$6,'production_run',$7,$8,$9)`,
      [
        session.tenantId, args.branchId, n.ingredientId, -n.need, n.cost,
        movementValuePaisaFromMilli(-n.need, n.milli), runRow.id,
        `Production — ${recipe.name}`, session.userId,
      ],
    );
  }
  await client.query(
    `INSERT INTO stock_movements
       (tenant_id, branch_id, ingredient_id, kind, qty_delta,
        unit_cost_paisa, value_paisa, ref_type, ref_id, note, created_by)
     VALUES ($1,$2,$3,'production_in',$4,$5,$6,'production_run',$7,$8,$9)`,
    [
      session.tenantId, args.branchId, recipe.output_ingredient_id, outputQty,
      outputUnitCost, costing.outputValuePaisa, runRow.id,
      `Production — ${recipe.name}`, session.userId,
    ],
  );
  // Stamp the produced ingredient's standing rate from this run's exact
  // milli cost — but only when it has never been costed (rate 0/NULL);
  // see productionOutputRateUpdate. Without this, a produced ingredient
  // keeps cost 0 and the stock-levels view values its on-hand stock at
  // Rs 0 even though the ledger carries the exact production value.
  const rateUpdate = productionOutputRateUpdate(
    outputUnitCost,
    costing.outputUnitMilliPaisa,
    recipe.output_ingredient_id,
    session.tenantId,
  );
  await client.query(rateUpdate.text, rateUpdate.params);
  await audit(client, session, "inventory.production.run", "production_run", runRow.id, {
    recipe_id: args.recipeId,
    branch_id: args.branchId,
    batches: args.batches,
    output_qty_base: outputQty,
    unit_cost_paisa: outputUnitCost,
    output_unit_milli_paisa: costing.outputUnitMilliPaisa,
    total_input_cost_paisa: totalInputCostPaisa,
    total_input_milli_paisa: costing.totalInputMilliPaisa,
  });
  return {
    ok: true,
    run: {
      ...runRow,
      batches: qtyNum(runRow.batches),
      output_qty_base: qtyNum(runRow.output_qty_base),
      unit_cost_paisa: Number(runRow.unit_cost_paisa),
    },
  };
}

export async function fetchProductionRuns(client: PoolClient) {
  const res = await client.query(
    `SELECT r.*, pr.name AS recipe_name, b.name AS branch_name,
            oi.name AS output_ingredient_name, oi.unit AS output_unit,
            u.full_name AS created_by_name
       FROM production_runs r
       JOIN production_recipes pr ON pr.id = r.recipe_id
       JOIN branches b ON b.id = r.branch_id
       JOIN ingredients oi ON oi.id = pr.output_ingredient_id
       JOIN users u ON u.id = r.created_by
      ORDER BY r.created_at DESC
      LIMIT 200`,
  );
  return res.rows.map((r) => ({
    ...r,
    batches: qtyNum(r.batches),
    output_qty_base: qtyNum(r.output_qty_base),
    unit_cost_paisa: Number(r.unit_cost_paisa),
  }));
}
