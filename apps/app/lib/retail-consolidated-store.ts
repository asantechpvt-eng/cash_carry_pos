// DB access for the consolidated reports (Phase B/D5, spec §3.6).
// All queries run inside the caller's withTenant transaction, so
// RLS confines every read to the caller's tenant. The pure rules
// (Σ branches = chain, FIFO credit attribution, department tie)
// live in lib/retail-consolidated.ts; this module only moves rows
// and shapes them for the API.
//
// Supplier-ledger limitation (D3 carry-forward, documented not
// fixed): the consolidated supplier figures use the SAME
// attribution as D3 — GRN purchases carry branch_id; manual
// supplier_transactions rows and unattributed / mixed RTV claims
// have NO branch dimension, so per-branch supplier payables are
// attributable-only (manual rows + unattributed claims are
// consolidated-only, excluded from a per-branch view). An exact
// per-branch payable needs branch_id columns on
// supplier_transactions + retail_purchase_returns — a future
// migration, NOT added here. See the D5 build notes for the
// payment-sign paragraph (summarizeSupplierLedger vs stored
// negative payments).
import type { PoolClient } from "pg";
import { splitLegsFromStored } from "@/lib/retail-split";
import {
  attributeCreditByBranch,
  expiryAlertsByBranch,
  stockValueByBranch,
  summarizeConsolidatedPnL,
  summarizeDepartmentSales,
  type BranchCreditOutstanding,
  type BranchExpiryAlert,
  type BranchStockValue,
  type ConsolidatedBranchKpis,
  type CreditAttributionEntry,
  type DepartmentSalesCard,
} from "@/lib/retail-consolidated";
import {
  fetchSupplierLedger,
  type SupplierLedgerRow,
} from "@/lib/retail-supplier-ledger-store";
import {
  resolveBakeryDeptSettings,
  type BakeryDeptSettingsRow,
} from "@/lib/bakery-dept-settings";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface BranchRef {
  id: string;
  name: string;
}

export async function fetchActiveBranches(
  client: PoolClient,
): Promise<BranchRef[]> {
  const res = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM branches WHERE is_active = true ORDER BY name",
  );
  return res.rows;
}

export async function fetchDepartmentsList(
  client: PoolClient,
): Promise<{ id: string; name: string }[]> {
  const res = await client.query<{ id: string; name: string }>(
    "SELECT id, name FROM departments WHERE is_active = true ORDER BY name",
  );
  return res.rows;
}

/** Per-branch stock value: batch qty × batch cost, the batch's
 *  branch via its location (a NULL location is the Main Branch's
 *  store, 147). */
export async function fetchPerBranchStockValue(
  client: PoolClient,
  branches: readonly BranchRef[],
): Promise<BranchStockValue[]> {
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches ORDER BY created_at, name LIMIT 1",
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  // (speed audit Dec 14) Aggregate in SQL — this read every batch
  // row into JS on every dashboard/consolidated load. Per-batch
  // rounding matches stockValueByBranch exactly
  // (SUM(ROUND(qty*cost))), and the pure helper still shapes the
  // result (zero rows for empty branches, name sort) from one
  // synthetic row per branch group.
  const rows = await client.query(
    `SELECT COALESCE(l.branch_id, $1) AS branch_id,
            br.name AS branch_name,
            COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS stock_value_paisa,
            COUNT(*)::int AS batch_count
       FROM stock_batches b
       LEFT JOIN stock_locations l ON l.id = b.location_id
       LEFT JOIN branches br ON br.id = COALESCE(l.branch_id, $1)
      WHERE b.qty_on_hand > 0
      GROUP BY COALESCE(l.branch_id, $1), br.name`,
    [mainBranchId],
  );
  const shaped = stockValueByBranch(
    rows.rows.map((r) => ({
      branch_id: (r.branch_id as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      qty_on_hand: 1,
      cost_paisa: num(r.stock_value_paisa),
    })),
    branches,
  );
  const countByBranch = new Map(
    rows.rows.map((r) => [
      (r.branch_id as string | null) ?? "",
      num(r.batch_count),
    ]),
  );
  return shaped.map((row) => ({
    ...row,
    batch_count: countByBranch.get(row.branch_id ?? "") ?? 0,
  }));
}

/** Per-branch credit outstanding (FIFO attribution, see
 *  lib/retail-consolidated.ts): credit sales carry their sale's
 *  branch; payments settle the oldest lots first. */
export async function fetchPerBranchCredit(
  client: PoolClient,
  branches: readonly BranchRef[],
): Promise<{
  per_branch: BranchCreditOutstanding[];
  unallocated_paisa: number;
  total_outstanding_paisa: number;
}> {
  const res = await client.query(
    `SELECT t.kind, t.amount_paisa, t.created_at,
            s.branch_id, br.name AS branch_name
       FROM credit_transactions t
       LEFT JOIN retail_sales s ON s.id = t.sale_id
       LEFT JOIN branches br ON br.id = s.branch_id
      ORDER BY t.created_at, t.id`,
  );
  const entries: CreditAttributionEntry[] = res.rows.map((r) => ({
    kind: r.kind as string,
    amount_paisa: num(r.amount_paisa),
    created_at: r.created_at as string,
    branch_id:
      r.kind === "credit_sale" ? ((r.branch_id as string | null) ?? null) : null,
    branch_name:
      r.kind === "credit_sale" ? ((r.branch_name as string | null) ?? null) : null,
  }));
  return attributeCreditByBranch(entries, branches);
}

export interface ConsolidatedReport {
  from: string;
  to: string;
  branch_filter: string | null;
  department_filter: string | null;
  branches: BranchRef[];
  departments: { id: string; name: string }[];
  scopes: { scheme: string; loyalty: string };
  per_branch: ConsolidatedBranchKpis[];
  chain: ConsolidatedBranchKpis;
  stock_by_branch: BranchStockValue[];
  credit_by_branch: BranchCreditOutstanding[];
  credit_unallocated_paisa: number;
  credit_total_outstanding_paisa: number;
  departments_cards: DepartmentSalesCard[];
  department_total_sales_paisa: number;
  expiry_by_branch: BranchExpiryAlert[];
  supplier: SupplierLedgerRow[];
  supplier_limitation: string;
}

export const SUPPLIER_LEDGER_LIMITATION =
  "Per-branch supplier payables are attributable-only: GRN purchases carry a branch, but manual supplier-transaction rows (openings, payments, adjustments) and purchase-return claims that name no batch or span branches carry no branch dimension, so they are consolidated-only and excluded from a per-branch view. An exact per-branch payable needs branch_id columns on supplier_transactions and retail_purchase_returns (a future migration).";

/**
 * The consolidated report: per-branch + chain sales/P&L, stock
 * value, credit outstanding, per-department sales + profit, expiry
 * alerts, and the supplier ledger (consolidated + per-branch
 * attributable). When a branch or department filter is given, the
 * SALES figures narrow to that slice (the stock/credit/supplier
 * sections stay whole unless the branch filter narrows them too —
 * stock value and credit narrow by branch, supplier by branch
 * attribution); the chain row is then that slice's total.
 */
export async function fetchConsolidatedReport(
  client: PoolClient,
  args: { from: string; to: string; branchId?: string | null; departmentId?: string | null },
): Promise<ConsolidatedReport> {
  const branchId = args.branchId ?? null;
  const departmentId = args.departmentId ?? null;
  const branches = await fetchActiveBranches(client);
  const departments = await fetchDepartmentsList(client);
  const settingsRes = await client.query(
    "SELECT dept_scheme_scope, dept_loyalty_scope FROM tenant_settings LIMIT 1",
  );
  const scopes = resolveBakeryDeptSettings(
    (settingsRes.rows[0] ?? null) as BakeryDeptSettingsRow | null,
  );

  // Sales rows in range (Karachi calendar days), optionally
  // narrowed by branch; department narrowing happens at the ITEM
  // level below (a sale counts for a department when any of its
  // lines carries that department snapshot).
  const saleValues: unknown[] = [args.from, args.to];
  let saleBranchSql = "";
  if (branchId !== null) {
    saleValues.push(branchId);
    saleBranchSql = ` AND s.branch_id = $${saleValues.length}`;
  }
  const salesRes = await client.query(
    `SELECT s.id, s.branch_id, b.name AS branch_name,
            s.status, s.payment_method, s.payment_status, s.amount_received_paisa, s.total_paisa, s.returned_paisa,
            s.split_legs
       FROM retail_sales s
       LEFT JOIN branches b ON b.id = s.branch_id
      WHERE ${shiftDateSql("s.created_at")} >= $1::date
        AND ${shiftDateSql("s.created_at")} <= $2::date${saleBranchSql}
      ORDER BY s.created_at ASC, s.id ASC`,
    saleValues,
  );
  // Completed sales' lines at current product cost (the P&L
  // estimate's cost leg), with the department snapshot.
  const itemValues: unknown[] = [args.from, args.to];
  let itemBranchSql = "";
  if (branchId !== null) {
    itemValues.push(branchId);
    itemBranchSql = ` AND s.branch_id = $${itemValues.length}`;
  }
  let itemDeptSql = "";
  if (departmentId === "general") {
    // No placeholder in the IS NULL clause — pushing the value
    // would bind one parameter too many (500 on general filter).
    itemDeptSql = ` AND i.department_id IS NULL`;
  } else if (departmentId !== null) {
    itemValues.push(departmentId);
    itemDeptSql = ` AND i.department_id = $${itemValues.length}`;
  }
  const itemsRes = await client.query(
    `SELECT s.branch_id, i.department_id, d.name AS department_name,
            i.base_qty, COALESCE(i.cost_paisa, p.cost_paisa, 0) AS cost_paisa, i.line_total_paisa, i.sale_id,
            (SELECT COALESCE(SUM(ri.qty * i.factor_to_base), 0)
               FROM retail_sale_return_items ri
              WHERE ri.sale_item_id = i.id) AS returned_base_qty
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
       LEFT JOIN departments d ON d.id = i.department_id
      WHERE s.status = 'completed'
        AND ${shiftDateSql("s.created_at")} >= $1::date
        AND ${shiftDateSql("s.created_at")} <= $2::date${itemBranchSql}${itemDeptSql}`,
    itemValues,
  );
  const itemRows = itemsRes.rows.map((r) => ({
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: null as string | null,
    base_qty: num(r.base_qty),
    cost_paisa: num(r.cost_paisa),
    line_total_paisa: num(r.line_total_paisa),
    department_id: (r.department_id as string | null) ?? null,
    department_name: (r.department_name as string | null) ?? null,
    sale_id: r.sale_id as string,
    returned_base_qty: num(r.returned_base_qty),
  }));
  // When a department filter is set, the SALES side counts only
  // sales that have at least one line in that department (their
  // full totals — a bill is one bill, never split across the P&L).
  const saleRows = salesRes.rows
    .filter((r) => {
      if (departmentId === null) return true;
      if (r.status !== "completed") return true;
      return itemRows.some(
        (i) =>
          i.sale_id === (r.id as string) &&
          (departmentId === "general"
            ? i.department_id === null
            : i.department_id === departmentId),
      );
    })
    .map((r) => ({
      branch_id: (r.branch_id as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      status: r.status as string,
      payment_method: r.payment_method as string,
      payment_status: (r.payment_status as string | null) ?? null,
      amount_received_paisa: Number(r.amount_received_paisa ?? 0),
      total_paisa: num(r.total_paisa),
      returned_paisa: num(r.returned_paisa),
      split_legs: splitLegsFromStored(r.split_legs),
    }));
  const pnl = summarizeConsolidatedPnL({
    sales: saleRows,
    items: itemRows.map((i) => ({
      branch_id: i.branch_id,
      base_qty: i.base_qty,
      cost_paisa: i.cost_paisa,
      line_total_paisa: i.line_total_paisa,
      returned_base_qty: i.returned_base_qty,
    })),
    branches,
  });
  const dept = summarizeDepartmentSales(
    itemRows.map((i) => ({
      department_id: i.department_id,
      department_name: i.department_name,
      base_qty: i.base_qty,
      cost_paisa: i.cost_paisa,
      line_total_paisa: i.line_total_paisa,
    })),
  );

  // Stock value + credit: whole-tenant unless a branch narrows them.
  const stockAll = await fetchPerBranchStockValue(client, branches);
  const stockByBranch =
    branchId === null
      ? stockAll
      : stockAll.filter((s) => s.branch_id === branchId);
  const creditAll = await fetchPerBranchCredit(client, branches);
  const creditByBranch =
    branchId === null
      ? creditAll.per_branch
      : creditAll.per_branch.filter((c) => c.branch_id === branchId);

  // Expiry alerts per branch (next 30 days), valued at batch cost.
  const main = await client.query<{ id: string }>(
    "SELECT id FROM branches ORDER BY created_at, name LIMIT 1",
  );
  const mainBranchId = main.rows[0]?.id ?? null;
  const expiryRes = await client.query(
    `SELECT COALESCE(l.branch_id, $1) AS branch_id,
            br.name AS branch_name,
            b.expiry_date::text AS expiry_date,
            b.qty_on_hand, b.cost_paisa
       FROM stock_batches b
       LEFT JOIN stock_locations l ON l.id = b.location_id
       LEFT JOIN branches br ON br.id = COALESCE(l.branch_id, $1)
      WHERE b.qty_on_hand > 0 AND b.expiry_date IS NOT NULL`,
    [mainBranchId],
  );
  const expiryAll = expiryAlertsByBranch(
    expiryRes.rows.map((r) => ({
      branch_id: (r.branch_id as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      expiry_date: (r.expiry_date as string | null) ?? null,
      qty_on_hand: num(r.qty_on_hand),
      cost_paisa: num(r.cost_paisa),
    })),
    branches,
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Karachi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  );
  const expiryByBranch =
    branchId === null
      ? expiryAll
      : expiryAll.filter((e) => e.branch_id === branchId);

  // Supplier ledger: consolidated + (when a branch is picked) the
  // attributable-only per-branch view, same semantics as D3.
  const supplier = await fetchSupplierLedger(client, null, {
    branchId: branchId ?? null,
  });

  return {
    from: args.from,
    to: args.to,
    branch_filter: branchId ?? "all",
    department_filter: departmentId ?? "all",
    branches,
    departments,
    scopes: { scheme: scopes.dept_scheme_scope, loyalty: scopes.dept_loyalty_scope },
    per_branch: pnl.per_branch,
    chain: pnl.chain,
    stock_by_branch: stockByBranch,
    credit_by_branch: creditByBranch,
    credit_unallocated_paisa: creditAll.unallocated_paisa,
    credit_total_outstanding_paisa: creditAll.total_outstanding_paisa,
    departments_cards: dept.departments,
    department_total_sales_paisa: dept.total_sales_paisa,
    expiry_by_branch: expiryByBranch,
    supplier,
    supplier_limitation: SUPPLIER_LEDGER_LIMITATION,
  };
}
