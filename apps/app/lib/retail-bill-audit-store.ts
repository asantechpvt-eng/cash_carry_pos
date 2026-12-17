// DB access for Deleted / Edited Bill Audit (owner Dec 9, 2026,
// Nimbus copy 4/5). Runs inside the caller's withTenant
// transaction (RLS confines reads to the tenant).
//
// One row per bill change, unioned from the three honest sources:
//   1. audit_log bill-change rows (void today; delete/edit if such
//      a path is ever added) joined to the bill when it still
//      exists — before = bill total minus returns made before the
//      change, after = 0 for void/delete, snapshot amounts for
//      edit. New rows carry a full snapshot in details; old rows
//      read what the bill itself still proves, nothing guessed.
//   2. Void sales with NO audit row (older/imported): actor is
//      the stamped voided_by (248, unknown on older rows),
//      changed_at is voided_at (updated_at fallback), reason is
//      the stored void_reason.
//   3. retail_sale_returns: before = bill total minus earlier
//      returns, after = before minus this return — exact from
//      the return ledger itself.
// Date rule: a change belongs to the range by its own date in
// Asia/Karachi (the day the bill was voided/returned), matching
// the audit trail. Server-paged; page + totals share one WHERE.
import type { PoolClient } from "pg";
import {
  billChangeSummary,
  differencePaisa,
  returnLinesSummary,
  summarizeBillAuditTotals,
  type BillAuditRow,
  type BillAuditTotals,
  type BillAuditType,
} from "@/lib/retail-bill-audit";
import { billRefForSale } from "@/lib/retail-receipt";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}
function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = num(value);
  return Number.isFinite(n) ? n : null;
}
function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export interface BillAuditFilters {
  tenantId: string;
  from: string;
  to: string;
  branchId?: string | null;
  cashierId?: string | null;
  actorId?: string | null;
  type?: BillAuditType | null;
  q?: string | null;
  page?: number;
  pageSize?: number;
}

export interface BillAuditReport {
  rows: BillAuditRow[];
  totals: BillAuditTotals;
  total_rows: number;
  page: number;
  page_size: number;
  cashiers: { id: string; name: string }[];
  actors: { id: string; name: string }[];
}

// Every change row, normalised to one shape. $1/$2 are NOT used
// here — the range + filters apply outside, so the same CTE feeds
// the page, the totals and the export.
const CHANGES_CTE = `
  WITH changes AS (
    -- 1. Audited bill changes (void today; delete/edit future-proof)
    SELECT
      'audit:' || a.id::text AS row_id,
      CASE
        WHEN a.action = 'retail.sale.void' THEN 'voided'
        WHEN a.action IN ('retail.sale.delete', 'retail.sale.deleted') THEN 'deleted'
        ELSE 'edited'
      END AS type,
      s.id AS sale_id,
      COALESCE(a.entity_id, s.id::text) AS sale_ref_id,
      s.created_at AS bill_at,
      a.created_at AS changed_at,
      s.cashier_user_id AS cashier_id,
      cu.full_name AS cashier_name,
      a.actor_user_id AS actor_id,
      au.full_name AS actor_name,
      COALESCE(a.details->>'approver_name', NULL) AS approver_name,
      COALESCE(s.branch_id, a.branch_id,
        NULLIF(a.details->>'branch_id', '')::uuid) AS branch_id,
      b.name AS branch_name,
      COALESCE(c.name, s.walk_in_name, a.details->>'customer_name') AS customer_name,
      COALESCE(NULLIF(a.details->>'items_count', '')::int, items.items_count) AS items_count,
      CASE
        WHEN a.action IN ('retail.sale.edit', 'retail.sale.update', 'retail.sale.modified')
          THEN NULLIF(a.details->>'before_paisa', '')::bigint
        WHEN s.id IS NOT NULL
          THEN s.total_paisa - COALESCE(prior_returns.paisa, 0)
        ELSE COALESCE(NULLIF(a.details->>'before_paisa', '')::bigint,
                      NULLIF(a.details->>'total_paisa', '')::bigint)
      END AS before_paisa,
      CASE
        WHEN a.action IN ('retail.sale.edit', 'retail.sale.update', 'retail.sale.modified')
          THEN NULLIF(a.details->>'after_paisa', '')::bigint
        ELSE 0
      END AS after_paisa,
      COALESCE(a.details->>'reason', s.void_reason) AS reason,
      a.details->>'change_summary' AS stored_summary,
      NULLIF(a.details->>'credit_reversed_paisa', '')::bigint AS credit_reversed_paisa,
      NULL::bigint AS refund_paisa,
      NULL::text AS return_no,
      COALESCE(s.payment_method, a.details->>'payment_method') AS payment_method,
      (a.details ? 'snapshot') AS has_snapshot
    FROM audit_log a
    LEFT JOIN retail_sales s
      ON s.id::text = a.entity_id
    LEFT JOIN users cu ON cu.id = s.cashier_user_id
    LEFT JOIN users au ON au.id = a.actor_user_id
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN branches b
      ON b.id = COALESCE(s.branch_id, a.branch_id,
        NULLIF(a.details->>'branch_id', '')::uuid)
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS items_count
        FROM retail_sale_items i WHERE i.sale_id = s.id
    ) items ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(r.total_paisa), 0) AS paisa
        FROM retail_sale_returns r
       WHERE r.sale_id = s.id AND r.created_at < a.created_at
    ) prior_returns ON true
    WHERE a.tenant_id = $1
      AND a.action IN (
      'retail.sale.void', 'retail.sale.delete', 'retail.sale.deleted',
      'retail.sale.edit', 'retail.sale.update', 'retail.sale.modified'
    )

    UNION ALL

    -- 2. Void sales with no audit row (older/imported) — actor unknown
    SELECT
      'void-sale:' || s.id::text,
      'voided',
      s.id,
      s.id::text,
      s.created_at,
      COALESCE(s.voided_at, s.updated_at),
      s.cashier_user_id,
      cu.full_name,
      s.voided_by,
      vu.full_name,
      NULL::text,
      s.branch_id,
      b.name,
      COALESCE(c.name, s.walk_in_name),
      items.items_count,
      s.total_paisa - COALESCE(prior_returns.paisa, 0),
      0,
      s.void_reason,
      NULL::text,
      NULL::bigint,
      NULL::bigint,
      NULL::text,
      s.payment_method,
      false
    FROM retail_sales s
    LEFT JOIN users cu ON cu.id = s.cashier_user_id
    LEFT JOIN users vu ON vu.id = s.voided_by
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN branches b ON b.id = s.branch_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS items_count
        FROM retail_sale_items i WHERE i.sale_id = s.id
    ) items ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(r.total_paisa), 0) AS paisa
        FROM retail_sale_returns r WHERE r.sale_id = s.id
    ) prior_returns ON true
    WHERE s.status = 'void'
      AND NOT EXISTS (
        SELECT 1 FROM audit_log a
         WHERE a.tenant_id = $1
           AND a.action = 'retail.sale.void'
           AND a.entity_id = s.id::text
      )

    UNION ALL

    -- 3. Line returns — the bill's net amount before/after, exact
    SELECT
      'return:' || r.id::text,
      'return_adjusted',
      s.id,
      s.id::text,
      s.created_at,
      r.created_at,
      s.cashier_user_id,
      cu.full_name,
      r.created_by,
      au.full_name,
      NULL::text,
      s.branch_id,
      b.name,
      COALESCE(c.name, s.walk_in_name),
      items.items_count,
      s.total_paisa - COALESCE(prior_returns.paisa, 0),
      s.total_paisa - COALESCE(prior_returns.paisa, 0) - r.total_paisa,
      r.reason,
      NULL::text,
      r.credit_reversed_paisa,
      r.refund_paisa,
      r.return_no,
      s.payment_method,
      false
    FROM retail_sale_returns r
    JOIN retail_sales s ON s.id = r.sale_id
    LEFT JOIN users cu ON cu.id = s.cashier_user_id
    LEFT JOIN users au ON au.id = r.created_by
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN branches b ON b.id = s.branch_id
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS items_count
        FROM retail_sale_items i WHERE i.sale_id = s.id
    ) items ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(pr.total_paisa), 0) AS paisa
        FROM retail_sale_returns pr
       WHERE pr.sale_id = s.id
         AND (pr.created_at < r.created_at
              OR (pr.created_at = r.created_at AND pr.id < r.id))
    ) prior_returns ON true
  )`;

function buildWhere(filters: BillAuditFilters): {
  where: string;
  params: unknown[];
} {
  // $1 is the tenant (the CTE's audit_log branches filter on it —
  // audit_log RLS is permissive, so the tenant filter is explicit).
  const params: unknown[] = [filters.tenantId, filters.from, filters.to];
  const clauses: string[] = [
    `${shiftDateSql("changed_at")} >= $2::date`,
    `${shiftDateSql("changed_at")} <= $3::date`,
  ];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    clauses.push(clause.replace("?", `$${params.length}`));
  };
  if (filters.branchId) push("branch_id = ?", filters.branchId);
  if (filters.cashierId) push("cashier_id = ?", filters.cashierId);
  if (filters.actorId) push("actor_id = ?", filters.actorId);
  if (filters.type) push("type = ?", filters.type);
  if (filters.q && filters.q.trim().length > 0) {
    const q = filters.q.trim();
    params.push(`${q.replace(/-/g, "").toUpperCase()}%`, `%${q}%`);
    clauses.push(
      `(UPPER(REPLACE(COALESCE(sale_ref_id, ''), '-', '')) LIKE $${params.length - 1}` +
        ` OR COALESCE(customer_name, '') ILIKE $${params.length}` +
        ` OR COALESCE(return_no, '') ILIKE $${params.length})`,
    );
  }
  return { where: clauses.join(" AND "), params };
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  bank_transfer: "Bank",
  split: "Split",
  credit: "Credit",
  jazzcash: "JazzCash",
  easypaisa: "Easypaisa",
  cash_on_delivery: "Cash on Delivery",
};

function shapeRow(
  r: Record<string, unknown>,
  returnLines: Map<string, { product_name: string; qty: number }[]>,
): BillAuditRow {
  const type = r.type as BillAuditType;
  const before = numOrNull(r.before_paisa);
  const after = numOrNull(r.after_paisa);
  const saleRef = strOrNull(r.sale_ref_id);
  const storedSummary = strOrNull(r.stored_summary);
  const rowId = r.row_id as string;
  const linesSummary =
    type === "return_adjusted"
      ? returnLinesSummary(returnLines.get(rowId) ?? [])
      : null;
  return {
    id: rowId,
    type,
    sale_id: strOrNull(r.sale_id),
    bill_ref: saleRef ? billRefForSale(saleRef) : "—",
    bill_at: r.bill_at ? new Date(r.bill_at as string).toISOString() : null,
    changed_at: new Date(r.changed_at as string).toISOString(),
    cashier_id: strOrNull(r.cashier_id),
    cashier_name: strOrNull(r.cashier_name),
    actor_id: strOrNull(r.actor_id),
    actor_name: strOrNull(r.actor_name),
    approver_name: strOrNull(r.approver_name),
    branch_id: strOrNull(r.branch_id),
    branch_name: strOrNull(r.branch_name),
    customer_name: strOrNull(r.customer_name),
    items_count: numOrNull(r.items_count),
    before_paisa: before,
    after_paisa: after,
    difference_paisa: differencePaisa(before, after),
    reason: strOrNull(r.reason),
    change_summary:
      storedSummary ??
      billChangeSummary({
        type,
        itemsCount: numOrNull(r.items_count),
        creditReversedPaisa: numOrNull(r.credit_reversed_paisa),
        refundPaisa: numOrNull(r.refund_paisa),
        returnNo: strOrNull(r.return_no),
        linesSummary,
      }),
    payment_label: r.payment_method
      ? (PAYMENT_LABELS[r.payment_method as string] ??
        (r.payment_method as string))
      : null,
    return_no: strOrNull(r.return_no),
    has_snapshot: r.has_snapshot === true,
  };
}

/** Returned lines for the return rows on this page/export set. */
async function fetchReturnLines(
  client: PoolClient,
  rowIds: string[],
): Promise<Map<string, { product_name: string; qty: number }[]>> {
  const returnIds = rowIds
    .filter((id) => id.startsWith("return:"))
    .map((id) => id.slice("return:".length));
  const map = new Map<string, { product_name: string; qty: number }[]>();
  if (returnIds.length === 0) return map;
  const res = await client.query(
    `SELECT ri.return_id, ri.qty, i.product_name
       FROM retail_sale_return_items ri
       JOIN retail_sale_items i ON i.id = ri.sale_item_id
      WHERE ri.return_id = ANY($1::uuid[])
      ORDER BY ri.created_at ASC`,
    [returnIds],
  );
  for (const row of res.rows) {
    const key = `return:${row.return_id as string}`;
    const list = map.get(key) ?? [];
    list.push({
      product_name: row.product_name as string,
      qty: Number(row.qty),
    });
    map.set(key, list);
  }
  return map;
}

export async function fetchBillAudit(
  client: PoolClient,
  filters: BillAuditFilters,
): Promise<BillAuditReport> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 50, 1), 200);
  const { where, params } = buildWhere(filters);

  const pageRes = await client.query(
    `${CHANGES_CTE}
     SELECT * FROM changes WHERE ${where}
     ORDER BY changed_at DESC, row_id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  const totalsRes = await client.query(
    `${CHANGES_CTE}
     SELECT COUNT(*) AS total_rows,
            COUNT(*) FILTER (WHERE type = 'voided') AS voided_count,
            COALESCE(SUM(GREATEST(before_paisa - after_paisa, 0))
              FILTER (WHERE type = 'voided'), 0) AS voided_paisa,
            COUNT(*) FILTER (WHERE type = 'return_adjusted') AS return_count,
            COALESCE(SUM(GREATEST(before_paisa - after_paisa, 0))
              FILTER (WHERE type = 'return_adjusted'), 0) AS return_paisa,
            COUNT(*) FILTER (WHERE type = 'deleted') AS deleted_count,
            COALESCE(SUM(GREATEST(before_paisa - after_paisa, 0))
              FILTER (WHERE type = 'deleted'), 0) AS deleted_paisa,
            COUNT(*) FILTER (WHERE type = 'edited') AS edited_count,
            COALESCE(SUM(after_paisa - before_paisa)
              FILTER (WHERE type = 'edited'), 0) AS edited_difference_paisa
       FROM (SELECT * FROM changes WHERE ${where}) f`,
    params,
  );
  // Filter choices come from the range itself (branch lock still
  // applies: a bound staff member only ever sees own-branch names).
  const peopleParams: unknown[] = [filters.tenantId, filters.from, filters.to];
  let peopleWhere = `${shiftDateSql("changed_at")} >= $2::date
        AND ${shiftDateSql("changed_at")} <= $3::date`;
  if (filters.branchId) {
    peopleParams.push(filters.branchId);
    peopleWhere += ` AND branch_id = $${peopleParams.length}`;
  }
  const cashiersRes = await client.query(
    `${CHANGES_CTE}
     SELECT DISTINCT cashier_id AS id, cashier_name AS name
       FROM changes
      WHERE ${peopleWhere} AND cashier_id IS NOT NULL
      ORDER BY cashier_name`,
    peopleParams,
  );
  const actorsRes = await client.query(
    `${CHANGES_CTE}
     SELECT DISTINCT actor_id AS id, actor_name AS name
       FROM changes
      WHERE ${peopleWhere} AND actor_id IS NOT NULL
      ORDER BY actor_name`,
    peopleParams,
  );

  const returnLines = await fetchReturnLines(
    client,
    pageRes.rows.map((r) => r.row_id as string),
  );
  const t = totalsRes.rows[0] ?? {};
  const voidedPaisa = num(t.voided_paisa ?? 0);
  const returnPaisa = num(t.return_paisa ?? 0);
  const deletedPaisa = num(t.deleted_paisa ?? 0);
  return {
    rows: pageRes.rows.map((r) => shapeRow(r, returnLines)),
    totals: {
      rows: num(t.total_rows ?? 0),
      voided_count: num(t.voided_count ?? 0),
      voided_paisa: voidedPaisa,
      return_count: num(t.return_count ?? 0),
      return_paisa: returnPaisa,
      deleted_count: num(t.deleted_count ?? 0),
      deleted_paisa: deletedPaisa,
      edited_count: num(t.edited_count ?? 0),
      edited_difference_paisa: num(t.edited_difference_paisa ?? 0),
      removed_paisa: voidedPaisa + returnPaisa + deletedPaisa,
    },
    total_rows: num(t.total_rows ?? 0),
    page,
    page_size: pageSize,
    cashiers: cashiersRes.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
    })),
    actors: actorsRes.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
    })),
  };
}

/** Every filtered row for the export — same WHERE, same order. */
export async function fetchBillAuditExportRows(
  client: PoolClient,
  filters: BillAuditFilters,
): Promise<{ rows: BillAuditRow[]; totals: BillAuditTotals }> {
  const { where, params } = buildWhere(filters);
  const res = await client.query(
    `${CHANGES_CTE}
     SELECT * FROM changes WHERE ${where}
     ORDER BY changed_at DESC, row_id DESC
     LIMIT 10000`,
    params,
  );
  const returnLines = await fetchReturnLines(
    client,
    res.rows.map((r) => r.row_id as string),
  );
  const rows = res.rows.map((r) => shapeRow(r, returnLines));
  return { rows, totals: summarizeBillAuditTotals(rows) };
}

/**
 * Full before-snapshot of one bill for the audit row written by
 * the void/return routes: amounts, items, payment, customer,
 * branch, cashier — so the report stays exact even if the bill
 * row is ever removed later. Returns null when the sale is gone.
 */
export async function fetchBillSnapshot(
  client: PoolClient,
  saleId: string,
): Promise<Record<string, unknown> | null> {
  const res = await client.query(
    `SELECT s.id, s.branch_id, b.name AS branch_name,
            s.counter_no, s.cashier_user_id, cu.full_name AS cashier_name,
            COALESCE(c.name, s.walk_in_name) AS customer_name,
            s.status, s.payment_method, s.payment_status,
            s.amount_received_paisa, s.subtotal_paisa, s.discount_paisa,
            s.total_paisa, s.returned_paisa, s.created_at,
            (SELECT COUNT(*)::int FROM retail_sale_items i
              WHERE i.sale_id = s.id) AS items_count,
            (SELECT COALESCE(SUM(i.base_qty), 0) FROM retail_sale_items i
              WHERE i.sale_id = s.id) AS units
       FROM retail_sales s
       LEFT JOIN branches b ON b.id = s.branch_id
       LEFT JOIN users cu ON cu.id = s.cashier_user_id
       LEFT JOIN customers c ON c.id = s.customer_id
      WHERE s.id = $1`,
    [saleId],
  );
  const s = res.rows[0];
  if (!s) return null;
  const linesRes = await client.query(
    `SELECT product_name, qty, unit_price_paisa, line_total_paisa
       FROM retail_sale_items WHERE sale_id = $1 ORDER BY created_at ASC`,
    [saleId],
  );
  const total = num(s.total_paisa);
  const returned = num(s.returned_paisa ?? 0);
  return {
    bill_ref: billRefForSale(s.id as string),
    branch_id: s.branch_id,
    branch_name: s.branch_name,
    counter_no: num(s.counter_no),
    cashier_user_id: s.cashier_user_id,
    cashier_name: s.cashier_name,
    customer_name: s.customer_name,
    status: s.status,
    payment_method: s.payment_method,
    payment_status: s.payment_status,
    amount_received_paisa: numOrNull(s.amount_received_paisa),
    subtotal_paisa: num(s.subtotal_paisa),
    discount_paisa: num(s.discount_paisa),
    total_paisa: total,
    returned_paisa: returned,
    net_paisa: total - returned,
    items_count: num(s.items_count),
    units: Number(s.units),
    bill_created_at: new Date(s.created_at as string).toISOString(),
    lines: linesRes.rows.map((l) => ({
      product_name: l.product_name as string,
      qty: Number(l.qty),
      unit_price_paisa: num(l.unit_price_paisa),
      line_total_paisa: num(l.line_total_paisa),
    })),
  };
}
