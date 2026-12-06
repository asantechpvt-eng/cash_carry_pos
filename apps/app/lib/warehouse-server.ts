// Warehouse (Train 36A) — server half. Every figure and every
// write goes through the EXISTING inventory machinery:
//
//   * stock levels / values — lib/inventory.ts fetchStockLevels
//     (the ledger summed at the exact standing rate, 070);
//   * period in/out — lib/inventory.ts stockInOutReport (Train 31's
//     own report, same period semantics, folded by lib/warehouse.ts);
//   * purchases — the 017 purchase-order store: a direct purchase
//     is a PO created already-'ordered' and received in full in the
//     same transaction via receivePurchaseOrder(), so it is
//     indistinguishable from a PO delivery in the ledger, the
//     Suppliers view and the future Expenses AUTO lines (36B);
//   * wastage — recordManualMovement (kind 'wastage', reason
//     required), the same writer the manual-movement route uses;
//   * counts — openStockCount / fetchCountDetail / closeStockCount,
//     the same machinery the Inventory counts routes drive.
//
// Nothing here forks a stock truth, a purchase store or a period
// definition: trading days always come from lib/reports'
// tradingDayOf / periodClause, so the central day-rule change
// (04:00 → midnight) flows through untouched.
import type { PoolClient } from "pg";
import type { NextResponse } from "next/server";
import {
  audit,
  requireFeature,
  requireRestaurantTenant,
  requireRole,
  requireSession,
  unauthorized,
  type SessionClaims,
} from "@/lib/api";
import {
  fetchStockLevels,
  findOpenCountConflict,
  openStockCount,
  saveCountLines,
  qtyNum,
  recordManualMovement,
  stockInOutReport,
  type PeriodFilters,
  type StockLevel,
} from "@/lib/inventory";
import {
  presentPo,
  receivePurchaseOrder,
} from "@/lib/inventory-extras";
import { tradingDayOf } from "@/lib/reports";
import { featureEnabledWithClient } from "@/lib/features";
import {
  WAREHOUSE_ROLES,
  foldWarehouseReport,
  type WarehouseReportLines,
} from "@/lib/warehouse";

/**
 * The warehouse gate: session, then the warehouse role list
 * (owner / supervisor / purchaser), then the restaurant-suite
 * business gate (retail NEVER — its godown system is a separate
 * product), then the inventory feature switch. Mirrors
 * inventoryGate()'s shape so routes read the same way.
 */
export async function warehouseGate(): Promise<
  { session: SessionClaims; denied: null } | { session: null; denied: NextResponse }
> {
  const session = await requireSession();
  if (!session) return { session: null, denied: unauthorized() };
  const roleDenied = await requireRole(session, WAREHOUSE_ROLES);
  if (roleDenied) return { session: null, denied: roleDenied };
  const businessDenied = await requireRestaurantTenant(session);
  if (businessDenied) return { session: null, denied: businessDenied };
  const featureDenied = await requireFeature(session, "inventory");
  if (featureDenied) return { session: null, denied: featureDenied };
  return { session, denied: null };
}

/** The desi sections surface is live for this tenant (069): for a
 *  plain restaurant the business gate forces the key off, so this
 *  one check is the whole "sections exist here" question. */
export async function sectionsEnabled(
  client: PoolClient,
  tenantId: string,
): Promise<boolean> {
  return featureEnabledWithClient(client, tenantId, "desi_section_inventory");
}

// ---------------------------------------------------------------------------
// Stock list — fetchStockLevels joined with the ingredient's home
// section tag (069) and usual vendor. The level rows (qty, value,
// low-stock flag) are fetchStockLevels' own, unmodified, so the
// Warehouse list can never disagree with the Inventory page.
// ---------------------------------------------------------------------------
export interface WarehouseStockRow extends StockLevel {
  section_id: string | null;
  section_name: string | null;
  supplier_id: string | null;
}

export async function fetchWarehouseStock(
  client: PoolClient,
  tenantId: string,
  branchId: string,
): Promise<{
  rows: WarehouseStockRow[];
  sectionsEnabled: boolean;
  sections: { id: string; name: string }[];
}> {
  const levels = await fetchStockLevels(client, branchId);
  const tags = await client.query<{
    id: string; section_id: string | null; supplier_id: string | null;
  }>(
    "SELECT id, section_id, supplier_id FROM ingredients WHERE is_active = true",
  );
  const tagById = new Map(tags.rows.map((r) => [r.id, r]));
  const enabled = await sectionsEnabled(client, tenantId);
  let sections: { id: string; name: string }[] = [];
  let sectionNames = new Map<string, string>();
  if (enabled) {
    const secs = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM inventory_sections WHERE is_active = true ORDER BY sort_order, name",
    );
    sections = secs.rows;
    sectionNames = new Map(secs.rows.map((r) => [r.id, r.name]));
  }
  return {
    sectionsEnabled: enabled,
    sections,
    rows: levels.map((l) => {
      const tag = tagById.get(l.ingredient_id);
      const sectionId = tag?.section_id ?? null;
      return {
        ...l,
        section_id: sectionId,
        section_name: sectionId ? (sectionNames.get(sectionId) ?? null) : null,
        supplier_id: tag?.supplier_id ?? null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Direct purchase — supplier + lines that arrived, received NOW.
// ---------------------------------------------------------------------------
export interface DirectPurchaseLineInput {
  ingredientId: string;
  qtyBase: number;
  /** The bill rate per base unit; null = the ingredient's standing
   *  rate (its cost_per_unit_paisa shadow), resolved at write time. */
  unitCostPaisa: number | null;
}

export type DirectPurchaseResult =
  | { ok: true; purchaseOrder: ReturnType<typeof presentPo>; receiptId: string }
  | { ok: false; error: string };

export async function recordDirectPurchase(
  client: PoolClient,
  session: SessionClaims,
  args: {
    supplierId: string;
    branchId: string;
    billNo: string | null;
    note: string | null;
    lines: DirectPurchaseLineInput[];
  },
): Promise<DirectPurchaseResult> {
  // ---- validate everything before writing anything (017's rule) ----
  const supplier = await client.query(
    "SELECT id FROM suppliers WHERE id = $1 AND is_active = true",
    [args.supplierId],
  );
  if (supplier.rowCount === 0) return { ok: false, error: "Supplier not found (or inactive)" };
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [args.branchId],
  );
  if (branch.rowCount === 0) return { ok: false, error: "Branch not found (or inactive)" };
  const lines: { ingredientId: string; qtyBase: number; unitCostPaisa: number }[] = [];
  for (const l of args.lines) {
    const ing = await client.query<{ cost_per_unit_paisa: number }>(
      "SELECT cost_per_unit_paisa FROM ingredients WHERE id = $1 AND is_active = true",
      [l.ingredientId],
    );
    if (ing.rowCount === 0) {
      return { ok: false, error: "An ingredient was not found (or is inactive)" };
    }
    lines.push({
      ingredientId: l.ingredientId,
      qtyBase: l.qtyBase,
      unitCostPaisa: l.unitCostPaisa ?? ing.rows[0].cost_per_unit_paisa,
    });
  }

  // ---- write: PO born 'ordered', its lines, then the standard
  // receive of every line in full — one goods receipt, one purchase
  // movement per line at the line's (bill) cost, PO ends 'received'.
  // The ingredient MASTER RATE is not touched: exactly the PO/GRN
  // precedent — the price lives on the PO line and the movement,
  // the standing rate stays what the owner set it to. ----
  const head = await client.query(
    `INSERT INTO purchase_orders
       (tenant_id, supplier_id, branch_id, status, expected_on, notes, created_by)
     VALUES ($1,$2,$3,'ordered',NULL,$4,$5) RETURNING id`,
    [session.tenantId, args.supplierId, args.branchId, args.note, session.userId],
  );
  const poId = head.rows[0].id as string;
  const receiveLines: { poLineId: string; qtyBase: number }[] = [];
  for (const l of lines) {
    const line = await client.query(
      `INSERT INTO purchase_order_lines
         (tenant_id, po_id, ingredient_id, qty_base, unit_cost_paisa)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [session.tenantId, poId, l.ingredientId, l.qtyBase, l.unitCostPaisa],
    );
    receiveLines.push({ poLineId: line.rows[0].id as string, qtyBase: l.qtyBase });
  }
  const received = await receivePurchaseOrder(
    client,
    session,
    poId,
    receiveLines,
    args.note ?? "Direct purchase",
  );
  if (!received.ok) {
    // Every input was validated above, so a refusal here is a
    // genuine surprise — throw so withTenant rolls the whole
    // purchase back rather than leaving a half-received PO.
    throw new Error(received.error);
  }
  if (args.billNo) {
    await client.query(
      "UPDATE goods_receipts SET bill_no = $2 WHERE id = $1",
      [received.receiptId, args.billNo],
    );
  }
  await audit(client, session, "warehouse.direct_purchase", "purchase_order", poId, {
    supplier_id: args.supplierId,
    branch_id: args.branchId,
    bill_no: args.billNo,
    lines: lines.length,
    total_paisa: received.po.total_received_paisa,
  });
  return { ok: true, purchaseOrder: received.po, receiptId: received.receiptId };
}

// ---------------------------------------------------------------------------
// Wastage — the manual-movement writer, reason required (the route
// enforces it too; this is the second line of defence).
// ---------------------------------------------------------------------------
export async function recordWastage(
  client: PoolClient,
  session: SessionClaims,
  args: { branchId: string; ingredientId: string; qtyBase: number; reason: string },
) {
  return recordManualMovement(client, session, {
    branchId: args.branchId,
    ingredientId: args.ingredientId,
    kind: "wastage",
    qtyDelta: -args.qtyBase,
    note: args.reason,
  });
}

// ---------------------------------------------------------------------------
// Suppliers — period totals + history from the GRN store (017).
// A receipt's value = SUM over its lines of qty x the PO line's
// agreed cost (rounded per line, the same arithmetic presentPo
// uses for total_received_paisa), so a supplier's period total is
// the sum of exactly the receipts listed under it. Demand receives
// (069) record no supplier — the demand flow never asks who
// supplied it — so they appear in stock and purchase totals but
// are NOT attributed to any supplier here.
// ---------------------------------------------------------------------------
export interface SupplierPurchaseRow {
  id: string;
  name: string;
  is_active: boolean;
  total_purchased_paisa: number;
  receipts_count: number;
  last_purchase_at: string | null;
}

export interface SupplierReceiptRow {
  id: string;
  po_id: string;
  supplier_id: string;
  supplier_name: string;
  branch_name: string;
  bill_no: string | null;
  note: string | null;
  created_at: string;
  created_by_name: string | null;
  total_paisa: number;
  lines: { ingredient_name: string; unit: string; qty_base: number; unit_cost_paisa: number }[];
}

/** Trading-day conditions on a receipt's created_at, as bare
 *  fragments (no WHERE) so the caller can place them in a JOIN ON
 *  or a WHERE as its join shape demands. */
function receiptDayConds(
  from: string | null,
  to: string | null,
  values: unknown[],
): string[] {
  const day = tradingDayOf("gr.created_at");
  const parts: string[] = [];
  if (from) {
    values.push(from);
    parts.push(`${day} >= $${values.length}::date`);
  }
  if (to) {
    values.push(to);
    parts.push(`${day} <= $${values.length}::date`);
  }
  return parts;
}

export async function fetchSupplierPurchases(
  client: PoolClient,
  f: { from: string | null; to: string | null },
): Promise<SupplierPurchaseRow[]> {
  const values: unknown[] = [];
  // The period conditions ride the receipts LEFT JOIN's ON, never a
  // WHERE: a supplier with no delivery in the period must still
  // list (at Rs 0), not vanish.
  const dayConds = receiptDayConds(f.from, f.to, values);
  const res = await client.query(
    `SELECT s.id, s.name, s.is_active,
            COALESCE(SUM(rl.line_total), 0)::int AS total_purchased_paisa,
            count(DISTINCT gr.id)::int AS receipts_count,
            (SELECT MAX(gr2.created_at) FROM goods_receipts gr2
               JOIN purchase_orders po2 ON po2.id = gr2.po_id
              WHERE po2.supplier_id = s.id) AS last_purchase_at
       FROM suppliers s
       LEFT JOIN purchase_orders po ON po.supplier_id = s.id
       LEFT JOIN goods_receipts gr ON gr.po_id = po.id
         ${dayConds.length ? `AND ${dayConds.join(" AND ")}` : ""}
       LEFT JOIN (
         SELECT gl.receipt_id,
                ROUND(gl.qty_base * pl.unit_cost_paisa)::int AS line_total
           FROM goods_receipt_lines gl
           JOIN purchase_order_lines pl ON pl.id = gl.po_line_id
       ) rl ON rl.receipt_id = gr.id
      GROUP BY s.id, s.name, s.is_active
      ORDER BY total_purchased_paisa DESC, s.name`,
    values,
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    is_active: r.is_active,
    total_purchased_paisa: Number(r.total_purchased_paisa ?? 0),
    receipts_count: Number(r.receipts_count ?? 0),
    last_purchase_at: r.last_purchase_at
      ? new Date(r.last_purchase_at as string).toISOString()
      : null,
  }));
}

export async function fetchSupplierReceipts(
  client: PoolClient,
  f: { from: string | null; to: string | null; supplierId: string | null; limit: number },
): Promise<SupplierReceiptRow[]> {
  const values: unknown[] = [];
  const parts: string[] = receiptDayConds(f.from, f.to, values);
  if (f.supplierId) {
    values.push(f.supplierId);
    parts.push(`po.supplier_id = $${values.length}`);
  }
  values.push(f.limit);
  const res = await client.query(
    `SELECT gr.id, gr.po_id, gr.bill_no, gr.note, gr.created_at,
            po.supplier_id, s.name AS supplier_name, b.name AS branch_name,
            u.full_name AS created_by_name,
            COALESCE((
              SELECT jsonb_agg(
                       jsonb_build_object(
                         'ingredient_name', i.name,
                         'unit', i.unit,
                         'qty_base', gl.qty_base,
                         'unit_cost_paisa', pl.unit_cost_paisa)
                       ORDER BY i.name)
                FROM goods_receipt_lines gl
                JOIN purchase_order_lines pl ON pl.id = gl.po_line_id
                JOIN ingredients i ON i.id = pl.ingredient_id
               WHERE gl.receipt_id = gr.id
            ), '[]'::jsonb) AS lines,
            COALESCE((
              SELECT SUM(ROUND(gl.qty_base * pl.unit_cost_paisa))::int
                FROM goods_receipt_lines gl
                JOIN purchase_order_lines pl ON pl.id = gl.po_line_id
               WHERE gl.receipt_id = gr.id
            ), 0) AS total_paisa
       FROM goods_receipts gr
       JOIN purchase_orders po ON po.id = gr.po_id
       JOIN suppliers s ON s.id = po.supplier_id
       JOIN branches b ON b.id = gr.branch_id
       LEFT JOIN users u ON u.id = gr.created_by
       ${parts.length ? `WHERE ${parts.join(" AND ")}` : ""}
      ORDER BY gr.created_at DESC
      LIMIT $${values.length}`,
    values,
  );
  return res.rows.map((r) => ({
    id: r.id,
    po_id: r.po_id,
    supplier_id: r.supplier_id,
    supplier_name: r.supplier_name,
    branch_name: r.branch_name,
    bill_no: r.bill_no ?? null,
    note: r.note ?? null,
    created_at: new Date(r.created_at as string).toISOString(),
    created_by_name: r.created_by_name ?? null,
    total_paisa: Number(r.total_paisa ?? 0),
    lines: ((r.lines as Record<string, unknown>[]) ?? []).map((l) => ({
      ingredient_name: l.ingredient_name as string,
      unit: l.unit as string,
      qty_base: qtyNum(l.qty_base),
      unit_cost_paisa: Number(l.unit_cost_paisa ?? 0),
    })),
  }));
}

// ---------------------------------------------------------------------------
// Counts — thin wrappers over the count machinery so the warehouse
// routes share the Inventory routes' exact behaviour (one open
// count per branch and scope, Train 43; closed counts frozen;
// close posts variance).
// ---------------------------------------------------------------------------
export async function openWarehouseCount(
  client: PoolClient,
  session: SessionClaims,
  branchId: string,
  note: string | null,
  sectionId: string | null = null,
): Promise<
  | { count: Awaited<ReturnType<typeof openStockCount>> }
  | { missing: true }
  | { conflict: string; conflictMessage: string }
> {
  const branch = await client.query(
    "SELECT id FROM branches WHERE id = $1 AND is_active = true",
    [branchId],
  );
  if (branch.rowCount === 0) return { missing: true };
  // The one-open rule is scope-aware since Train 43 (G12): a section
  // count blocks only its own scope and the all-sections scope.
  const clash = await findOpenCountConflict(client, branchId, sectionId);
  if (clash) return { conflict: clash.conflictId, conflictMessage: clash.message };
  const count = await openStockCount(client, session, branchId, note, sectionId);
  return { count };
}

export async function saveWarehouseCountLines(
  client: PoolClient,
  session: SessionClaims,
  countId: string,
  lines: { ingredientId: string; countedQty: number | null }[],
) {
  // The one shared save path (lib/inventory.ts saveCountLines) —
  // same frozen-closed semantics, plus the section-scope guard.
  return saveCountLines(client, session, countId, lines);
}

// ---------------------------------------------------------------------------
// Period report — Opening + the period's movements = Closing.
// Opening is the ledger's own cumulative value before the period
// (SUM of value_paisa, each movement at its day's cost — the same
// money the movements themselves carry); the period lines are
// Train 31's stockInOutReport folded by lib/warehouse.ts, so the
// tie is by construction: Closing − Opening === inOut net.
// ---------------------------------------------------------------------------
export interface WarehousePeriodReport {
  from: string;
  to: string | null;
  branch_id: string | null;
  opening_value_paisa: number;
  lines: WarehouseReportLines;
  closing_value_paisa: number;
}

export async function warehousePeriodReport(
  client: PoolClient,
  f: PeriodFilters,
): Promise<WarehousePeriodReport> {
  let from = f.from;
  if (!from) {
    const cur = await client.query<{ d: string }>(
      `SELECT (${tradingDayOf("now()")})::text AS d`,
    );
    from = cur.rows[0].d;
  }
  const values: unknown[] = [from];
  const branchCond = f.branchId ? "AND m.branch_id = $2" : "";
  if (f.branchId) values.push(f.branchId);
  const opening = await client.query<{ total: number }>(
    `SELECT COALESCE(SUM(m.value_paisa), 0)::int AS total
       FROM stock_movements m
      WHERE ${tradingDayOf("m.created_at")} < $1::date ${branchCond}`,
    values,
  );
  const summary = await stockInOutReport(client, {
    from,
    to: f.to,
    branchId: f.branchId,
  });
  const lines = foldWarehouseReport(summary.breakdown, summary.totals);
  const openingValue = opening.rows[0]?.total ?? 0;
  return {
    from,
    to: f.to,
    branch_id: f.branchId,
    opening_value_paisa: openingValue,
    lines,
    closing_value_paisa: openingValue + lines.net_paisa,
  };
}
