// ============================================================================
// Bakery section stock store — departments-as-sections (169, Nov 2026)
// ============================================================================
// The DB layer for the section-stock LEDGER
// (bakery_department_stock_movements). The balance of a raw material
// in a department is SUM(qty) over the ledger — never a stored column.
// Issue draws raw stock out of the karkhana godown (FEFO from
// stock_batches, exactly like production completion: UPDATE
// stock_batches + a ledger row per batch slice, so the batch lineage
// is exact). Consume / return draw from the OLDEST issue slices
// first (FEFO within the department), linked by source_movement_id,
// so COGS keeps its batch lineage. All functions run inside the
// caller's withTenant transaction. Every error is a plain sentence.
// ============================================================================

import type { PoolClient } from "pg";
import { audit, type SessionClaims } from "@/lib/api";
import { fetchKarkhanaLocation } from "@/lib/bakery-locations";
import { allocateFefo } from "@/lib/retail-sale";
import {
  allocateFromSlices,
  departmentBalanceFromMovements,
  signedQtyForKind,
  type BakeryDepartmentStockKind,
  type BakeryDepartmentStockRefType,
  type IssueSlice,
  type SliceAllocation,
} from "@/lib/bakery-section-stock";

export type SectionStockOutcome<T> =
  | { value: T }
  | { error: string; status: number; code?: string; missing?: boolean };

function num(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

export interface DepartmentBalanceRow {
  productId: string;
  productName: string;
  unit: string;
  balanceQty: number;
  /** Value of the stock still held, in paisa: open slices × cost. */
  stockValuePaisa: number;
}

export async function fetchDepartmentBalances(
  client: PoolClient,
  tenantId: string,
  departmentId: string,
): Promise<DepartmentBalanceRow[]> {
  const rows = await client.query<{
    product_id: string;
    name: string;
    unit: string;
    balance_qty: string;
  }>(
    `SELECT m.product_id, p.name, p.base_unit AS unit,
            COALESCE(SUM(m.qty), 0)::text AS balance_qty
       FROM bakery_department_stock_movements m
       JOIN products p ON p.id = m.product_id
      WHERE m.tenant_id = $1 AND m.department_id = $2
      GROUP BY m.product_id, p.name, p.base_unit
      ORDER BY p.name`,
    [tenantId, departmentId],
  );
  const out: DepartmentBalanceRow[] = [];
  for (const row of rows.rows) {
    const balanceQty = num(row.balance_qty);
    const slices = await fetchOpenIssueSlices(
      client,
      tenantId,
      departmentId,
      row.product_id,
    );
    let stockValuePaisa = 0;
    for (const slice of slices) {
      stockValuePaisa += Math.round(slice.remainingQty * (slice.unitCostPaisa ?? 0));
    }
    out.push({
      productId: row.product_id,
      productName: row.name,
      unit: row.unit || "",
      balanceQty,
      stockValuePaisa,
    });
  }
  return out;
}

export async function departmentBalance(
  client: PoolClient,
  tenantId: string,
  departmentId: string,
  productId: string,
): Promise<number> {
  const rows = await client.query<{ qty: string }>(
    `SELECT qty FROM bakery_department_stock_movements
      WHERE tenant_id = $1 AND department_id = $2 AND product_id = $3`,
    [tenantId, departmentId, productId],
  );
  return departmentBalanceFromMovements(rows.rows);
}

/** Every product's balance in every department — the Raw Materials
 * page's per-department breakdown (§7.2): one row per
 * product+department that holds stock (a zero balance after a full
 * consume still shows, so the department is not silently dropped
 * from the list). */
export interface DepartmentBreakdownRow {
  productId: string;
  productName: string;
  unit: string;
  departmentId: string;
  departmentName: string;
  balanceQty: number;
}

export async function fetchDepartmentBreakdown(
  client: PoolClient,
  tenantId: string,
): Promise<DepartmentBreakdownRow[]> {
  const rows = await client.query<{
    product_id: string;
    product_name: string;
    unit: string;
    department_id: string;
    department_name: string;
    balance_qty: string;
  }>(
    `SELECT m.product_id, p.name AS product_name, p.base_unit AS unit,
            m.department_id, d.name AS department_name,
            COALESCE(SUM(m.qty), 0)::text AS balance_qty
       FROM bakery_department_stock_movements m
       JOIN products p ON p.id = m.product_id
       JOIN departments d ON d.id = m.department_id
      WHERE m.tenant_id = $1
      GROUP BY m.product_id, p.name, p.base_unit, m.department_id, d.name
      ORDER BY p.name, d.name`,
    [tenantId],
  );
  return rows.rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    unit: row.unit || "",
    departmentId: row.department_id,
    departmentName: row.department_name,
    balanceQty: num(row.balance_qty),
  }));
}

// ---------------------------------------------------------------------------
// Open issue slices (FEFO within the department)
// ---------------------------------------------------------------------------

export async function fetchOpenIssueSlices(
  client: PoolClient,
  tenantId: string,
  departmentId: string,
  productId: string,
): Promise<IssueSlice[]> {
  const rows = await client.query<{
    id: string;
    batch_id: string | null;
    unit_cost_paisa: number | null;
    qty: string;
    used_qty: string;
  }>(
    `SELECT i.id, i.batch_id, i.unit_cost_paisa, i.qty,
            COALESCE(SUM(u.qty), 0)::text AS used_qty
       FROM bakery_department_stock_movements i
       LEFT JOIN bakery_department_stock_movements u
              ON u.source_movement_id = i.id AND u.kind IN ('consume', 'return')
      WHERE i.tenant_id = $1 AND i.department_id = $2
        AND i.product_id = $3 AND i.kind = 'issue'
      GROUP BY i.id, i.batch_id, i.unit_cost_paisa, i.qty, i.created_at
      ORDER BY i.created_at, i.id`,
    [tenantId, departmentId, productId],
  );
  const slices: IssueSlice[] = [];
  for (const row of rows.rows) {
    // used_qty is negative (consume/return rows are signed), so the
    // open remainder is the issue qty plus what was drawn from it.
    const remaining = num(row.qty) + num(row.used_qty);
    if (remaining <= 0) continue;
    slices.push({
      movementId: row.id,
      batchId: row.batch_id,
      unitCostPaisa: row.unit_cost_paisa,
      remainingQty: remaining,
    });
  }
  return slices;
}

// ---------------------------------------------------------------------------
// Movement history
// ---------------------------------------------------------------------------

export interface DepartmentStockHistoryRow {
  id: string;
  productId: string;
  productName: string;
  qty: number;
  kind: BakeryDepartmentStockKind;
  batchId: string | null;
  batchNo: string | null;
  unitCostPaisa: number | null;
  refType: BakeryDepartmentStockRefType | null;
  refId: string | null;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
}

export async function fetchDepartmentStockHistory(
  client: PoolClient,
  tenantId: string,
  departmentId: string,
  opts?: { productId?: string; limit?: number },
): Promise<DepartmentStockHistoryRow[]> {
  const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
  const params: unknown[] = [tenantId, departmentId];
  let productFilter = "";
  if (opts?.productId) {
    params.push(opts.productId);
    productFilter = ` AND m.product_id = $${params.length}`;
  }
  params.push(limit);
  const rows = await client.query<{
    id: string;
    product_id: string;
    product_name: string;
    qty: string;
    kind: string;
    batch_id: string | null;
    batch_no: string | null;
    unit_cost_paisa: number | null;
    ref_type: string | null;
    ref_id: string | null;
    note: string | null;
    created_by_name: string | null;
    created_at: string;
  }>(
    `SELECT m.id, m.product_id, p.name AS product_name, m.qty::text AS qty,
            m.kind, m.batch_id, b.batch_no, m.unit_cost_paisa,
            m.ref_type, m.ref_id::text AS ref_id, m.note,
            u.full_name AS created_by_name, m.created_at
       FROM bakery_department_stock_movements m
       JOIN products p ON p.id = m.product_id
       LEFT JOIN stock_batches b ON b.id = m.batch_id
       LEFT JOIN users u ON u.id = m.created_by
      WHERE m.tenant_id = $1 AND m.department_id = $2${productFilter}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.rows.map((row) => ({
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    qty: num(row.qty),
    kind: row.kind as BakeryDepartmentStockKind,
    batchId: row.batch_id,
    batchNo: row.batch_no,
    unitCostPaisa: row.unit_cost_paisa,
    refType: row.ref_type as BakeryDepartmentStockRefType | null,
    refId: row.ref_id,
    note: row.note,
    createdByName: row.created_by_name,
    createdAt: row.created_at,
  }));
}

// ---------------------------------------------------------------------------
// Issue — karkhana godown → department (FEFO from stock_batches)
// ---------------------------------------------------------------------------

export interface IssueToDepartmentInput {
  batchId?: string | null;
  refType?: BakeryDepartmentStockRefType;
  refId?: string | null;
  note?: string | null;
}

export async function issueToDepartment(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  qty: number,
  input?: IssueToDepartmentInput,
): Promise<SectionStockOutcome<SliceAllocation[]>> {
  if (!Number.isFinite(qty) || qty <= 0)
    return { error: "Issue quantity must be greater than zero", status: 400 };
  const dept = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = $1 AND tenant_id = $2",
    [departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  const product = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM products WHERE id = $1 AND tenant_id = $2 AND is_active = true",
    [productId, session.tenantId],
  );
  if (product.rowCount === 0)
    return { error: "Raw material not found", status: 404, missing: true };
  const karkhana = await fetchKarkhanaLocation(client, session.tenantId);
  if (!karkhana)
    return { error: "No production store is set up — add a store room location first", status: 400 };
  const batchesRes = await client.query<{
    id: string;
    qty_on_hand: string;
    cost_paisa: number | null;
  }>(
    `SELECT id, qty_on_hand, cost_paisa FROM stock_batches
      WHERE product_id = $1 AND location_id = $2 AND qty_on_hand > 0
      ORDER BY expiry_date NULLS LAST, received_at, id
      FOR UPDATE`,
    [productId, karkhana.id],
  );
  const allocation = allocateFefo(
    batchesRes.rows.map((b) => ({ id: b.id, qty_on_hand: num(b.qty_on_hand) })),
    qty,
  );
  if (!allocation) {
    const available = batchesRes.rows.reduce(
      (s, b) => Math.round((s + num(b.qty_on_hand)) * 1000) / 1000,
      0,
    );
    return {
      error: `Not enough ${product.rows[0].name} in the karkhana — ${available} available, ${qty} needed`,
      status: 400,
      code: "SECTION_STOCK_SHORT",
    };
  }
  const allocations: SliceAllocation[] = [];
  for (const alloc of allocation) {
    const batch = batchesRes.rows.find((b) => b.id === alloc.batch_id)!;
    const cost = num(batch.cost_paisa);
    await client.query(
      `UPDATE stock_batches SET qty_on_hand = qty_on_hand - $2, updated_at = now() WHERE id = $1`,
      [alloc.batch_id, alloc.qty],
    );
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'issue',$5,$6,$7,$8,$9,$10)
       RETURNING id`,
      [
        session.tenantId,
        departmentId,
        productId,
        signedQtyForKind("issue", alloc.qty),
        alloc.batch_id,
        cost,
        input?.refType ?? "manual",
        input?.refId ?? null,
        input?.note ?? null,
        session.userId,
      ],
    );
    allocations.push({
      movementId: inserted.rows[0].id,
      batchId: alloc.batch_id,
      unitCostPaisa: cost,
      qty: alloc.qty,
    });
  }
  await audit(client, session, "bakery.section_stock.issue", "department", departmentId, {
    product: product.rows[0].name,
    qty,
    department: dept.rows[0].name,
  });
  return { value: allocations };
}

// ---------------------------------------------------------------------------
// Consume — department → production (FIFO over issue slices)
// ---------------------------------------------------------------------------

/**
 * Write consume rows for allocations already planned (PLAN then
 * APPLY, like production completion): the caller allocated the
 * slices first, so a shortfall was already refused before any
 * write. Used by completeProductionOrder for department orders.
 */
export async function writeDepartmentConsumeRows(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  allocations: SliceAllocation[],
  input: ConsumeFromDepartmentInput,
): Promise<void> {
  for (const alloc of allocations) {
    await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, source_movement_id, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'consume',$5,$6,$7,$8,$9,$10,$11)`,
      [
        session.tenantId,
        departmentId,
        productId,
        signedQtyForKind("consume", alloc.qty),
        alloc.batchId,
        alloc.unitCostPaisa,
        alloc.movementId,
        input.refType,
        input.refId,
        input.note ?? null,
        session.userId,
      ],
    );
  }
}

export interface ConsumeFromDepartmentInput {
  refType: BakeryDepartmentStockRefType;
  refId: string | null;
  note?: string | null;
}

export async function consumeFromDepartment(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  qty: number,
  input: ConsumeFromDepartmentInput,
): Promise<SectionStockOutcome<SliceAllocation[]>> {
  if (!Number.isFinite(qty) || qty <= 0)
    return { error: "Consume quantity must be greater than zero", status: 400 };
  const slices = await fetchOpenIssueSlices(client, session.tenantId, departmentId, productId);
  const result = allocateFromSlices(slices, qty);
  if (result.shortfallQty > 0) {
    const balance = await departmentBalance(client, session.tenantId, departmentId, productId);
    const product = await client.query<{ name: string }>(
      "SELECT name FROM products WHERE id = $1",
      [productId],
    );
    return {
      error: `Not enough ${product.rows[0]?.name ?? "stock"} in this department — ${balance} on hand, ${qty} needed`,
      status: 400,
      code: "SECTION_STOCK_SHORT",
    };
  }
  await writeDepartmentConsumeRows(client, session, departmentId, productId, result.allocations, input);
  return { value: result.allocations };
}

// ---------------------------------------------------------------------------
// Return — department → karkhana (FIFO over issue slices, restores the
// godown batch so the stock is usable again).
// ---------------------------------------------------------------------------

export async function returnFromDepartment(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  qty: number,
  note?: string | null,
): Promise<SectionStockOutcome<SliceAllocation[]>> {
  if (!Number.isFinite(qty) || qty <= 0)
    return { error: "Return quantity must be greater than zero", status: 400 };
  const slices = await fetchOpenIssueSlices(client, session.tenantId, departmentId, productId);
  const result = allocateFromSlices(slices, qty);
  if (result.shortfallQty > 0) {
    const balance = await departmentBalance(client, session.tenantId, departmentId, productId);
    const product = await client.query<{ name: string }>(
      "SELECT name FROM products WHERE id = $1",
      [productId],
    );
    return {
      error: `Not enough ${product.rows[0]?.name ?? "stock"} in this department to return — ${balance} on hand, ${qty} requested`,
      status: 400,
      code: "SECTION_STOCK_SHORT",
    };
  }
  for (const alloc of result.allocations) {
    await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, source_movement_id, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'return',$5,$6,$7,'manual',NULL,$8,$9)`,
      [
        session.tenantId,
        departmentId,
        productId,
        signedQtyForKind("return", alloc.qty),
        alloc.batchId,
        alloc.unitCostPaisa,
        alloc.movementId,
        note ?? null,
        session.userId,
      ],
    );
    if (alloc.batchId) {
      await client.query(
        `UPDATE stock_batches SET qty_on_hand = qty_on_hand + $2, updated_at = now() WHERE id = $1`,
        [alloc.batchId, alloc.qty],
      );
    }
  }
  await audit(client, session, "bakery.section_stock.return", "department", departmentId, {
    productId,
    qty,
  });
  return { value: result.allocations };
}

// ---------------------------------------------------------------------------
// Adjust — a counted quantity (the row carries the signed delta).
// ---------------------------------------------------------------------------

export async function adjustDepartmentStock(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  countedQty: number,
  note?: string | null,
): Promise<SectionStockOutcome<{ balanceQty: number; delta: number }>> {
  if (!Number.isFinite(countedQty) || countedQty < 0)
    return { error: "Counted quantity must be zero or more", status: 400 };
  const dept = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE id = $1 AND tenant_id = $2",
    [departmentId, session.tenantId],
  );
  if (dept.rowCount === 0)
    return { error: "Department not found", status: 404, missing: true };
  const product = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM products WHERE id = $1 AND tenant_id = $2 AND is_active = true",
    [productId, session.tenantId],
  );
  if (product.rowCount === 0)
    return { error: "Raw material not found", status: 404, missing: true };
  const balance = await departmentBalance(client, session.tenantId, departmentId, productId);
  const delta = Math.round((countedQty - balance) * 1000) / 1000;
  if (delta === 0)
    return { error: `The count already matches — ${product.rows[0].name} is ${balance} in this department`, status: 400 };
  await client.query(
    `INSERT INTO bakery_department_stock_movements
       (tenant_id, department_id, product_id, qty, kind, ref_type, note, created_by)
     VALUES ($1,$2,$3,$4,'adjust','count',$5,$6)`,
    [
      session.tenantId,
      departmentId,
      productId,
      delta,
      note ?? null,
      session.userId,
    ],
  );
  await audit(client, session, "bakery.section_stock.adjust", "department", departmentId, {
    product: product.rows[0].name,
    countedQty,
    balance,
    delta,
  });
  return { value: { balanceQty: countedQty, delta } };
}

// ---------------------------------------------------------------------------
// Wastage — spoiled / spilled stock written off (FIFO over slices).
// ---------------------------------------------------------------------------

export async function wastageDepartmentStock(
  client: PoolClient,
  session: SessionClaims,
  departmentId: string,
  productId: string,
  qty: number,
  note?: string | null,
): Promise<SectionStockOutcome<SliceAllocation[]>> {
  if (!Number.isFinite(qty) || qty <= 0)
    return { error: "Wastage quantity must be greater than zero", status: 400 };
  const slices = await fetchOpenIssueSlices(client, session.tenantId, departmentId, productId);
  const result = allocateFromSlices(slices, qty);
  if (result.shortfallQty > 0) {
    const balance = await departmentBalance(client, session.tenantId, departmentId, productId);
    const product = await client.query<{ name: string }>(
      "SELECT name FROM products WHERE id = $1",
      [productId],
    );
    return {
      error: `Not enough ${product.rows[0]?.name ?? "stock"} in this department to write off — ${balance} on hand, ${qty} requested`,
      status: 400,
      code: "SECTION_STOCK_SHORT",
    };
  }
  for (const alloc of result.allocations) {
    await client.query(
      `INSERT INTO bakery_department_stock_movements
         (tenant_id, department_id, product_id, qty, kind, batch_id,
          unit_cost_paisa, source_movement_id, ref_type, ref_id, note, created_by)
       VALUES ($1,$2,$3,$4,'wastage',$5,$6,$7,'manual',NULL,$8,$9)`,
      [
        session.tenantId,
        departmentId,
        productId,
        signedQtyForKind("wastage", alloc.qty),
        alloc.batchId,
        alloc.unitCostPaisa,
        alloc.movementId,
        note ?? null,
        session.userId,
      ],
    );
  }
  await audit(client, session, "bakery.section_stock.wastage", "department", departmentId, {
    productId,
    qty,
  });
  return { value: result.allocations };
}
