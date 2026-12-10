// DB access for Bill Wise Gross Profit (owner Dec 9, 2026). Runs
// inside the caller's withTenant transaction (RLS confines reads
// to the tenant). Date rule matches G / A-01: a bill belongs to
// the range by its created_at in Asia/Karachi; returns net the
// SALE's range whenever they were made. COGS is actual batch
// cost (snapshot unit_cost_paisa first — product-delete safe),
// net of returned batches. Server-paged: the page query and the
// totals query share one WHERE, so totals always tie to the
// full filtered set, never just the page shown.
import type { PoolClient } from "pg";
import {
  shapeBillProfitRow,
  summarizeBillProfitTotals,
  type BillProfitRow,
  type BillProfitSort,
  type BillProfitTotals,
} from "@/lib/retail-bill-profit";
import { billRefForSale } from "@/lib/retail-receipt";
import { shiftDateSql, type ShiftSettings } from "@/lib/retail-shift-time";
import { fetchShiftSettings } from "@/lib/retail-shift-settings-store";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface BillProfitFilters {
  from: string;
  to: string;
  branchId?: string | null;
  customerId?: string | null;
  cashierId?: string | null;
  paymentMethod?: string | null;
  /** completed (default) | void | all */
  status?: string | null;
  q?: string | null;
  profitMinPaisa?: number | null;
  profitMaxPaisa?: number | null;
  sort?: BillProfitSort;
  page?: number;
  pageSize?: number;
}

export interface BillProfitReport {
  rows: BillProfitRow[];
  totals: BillProfitTotals;
  total_rows: number;
  page: number;
  page_size: number;
  cashiers: { id: string; name: string }[];
}

const SORT_SQL: Record<BillProfitSort, string> = {
  date_desc: "created_at DESC, sale_id DESC",
  date_asc: "created_at ASC, sale_id ASC",
  profit_desc: "gross_profit_paisa DESC, created_at DESC",
  profit_asc: "gross_profit_paisa ASC, created_at DESC",
  margin_desc: "margin_percent DESC NULLS LAST, created_at DESC",
  margin_asc: "margin_percent ASC NULLS LAST, created_at DESC",
  net_desc: "net_sale_paisa DESC, created_at DESC",
};

// One row per bill with every figure the screen shows. The
// profit/margin expressions live here once so the page, the
// totals, the profit-range filter and the export can never
// disagree.
const BILL_CTE = `
  WITH bills AS (
    SELECT
      s.id AS sale_id,
      s.branch_id,
      s.customer_id,
      s.cashier_user_id,
      s.walk_in_name,
      s.created_at,
      s.status,
      s.payment_method,
      s.payment_status,
      COALESCE(c.name, s.walk_in_name) AS customer_name,
      u.full_name AS cashier_name,
      b.name AS branch_name,
      COALESCE(items.items_count, 0) AS items_count,
      COALESCE(items.units, 0) AS units,
      s.subtotal_paisa AS gross_paisa,
      COALESCE(items.item_discount_paisa, 0) AS item_discount_paisa,
      s.discount_paisa,
      COALESCE(ret.returns_paisa, 0) AS returns_paisa,
      COALESCE(cogs.cogs_paisa, 0) AS cogs_paisa,
      COALESCE(retb.cogs_returned_paisa, 0) AS cogs_returned_paisa,
      (s.subtotal_paisa - s.discount_paisa - COALESCE(ret.returns_paisa, 0))
        AS net_sale_paisa,
      (COALESCE(cogs.cogs_paisa, 0) - COALESCE(retb.cogs_returned_paisa, 0))
        AS net_cogs_paisa,
      (s.subtotal_paisa - s.discount_paisa - COALESCE(ret.returns_paisa, 0))
        - (COALESCE(cogs.cogs_paisa, 0) - COALESCE(retb.cogs_returned_paisa, 0))
        AS gross_profit_paisa,
      CASE
        WHEN (s.subtotal_paisa - s.discount_paisa - COALESCE(ret.returns_paisa, 0)) > 0
        THEN ROUND(
          ((s.subtotal_paisa - s.discount_paisa - COALESCE(ret.returns_paisa, 0))
            - (COALESCE(cogs.cogs_paisa, 0) - COALESCE(retb.cogs_returned_paisa, 0)))::numeric
          / (s.subtotal_paisa - s.discount_paisa - COALESCE(ret.returns_paisa, 0)) * 1000
        ) / 10
        ELSE NULL
      END AS margin_percent
    FROM retail_sales s
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN users u ON u.id = s.cashier_user_id
    LEFT JOIN branches b ON b.id = s.branch_id
    LEFT JOIN (
      SELECT i.sale_id,
             COUNT(*) AS items_count,
             COALESCE(SUM(i.base_qty), 0) AS units,
             COALESCE(SUM(i.discount_paisa + i.scheme_discount_paisa), 0)
               AS item_discount_paisa
        FROM retail_sale_items i
       GROUP BY i.sale_id
    ) items ON items.sale_id = s.id
    LEFT JOIN (
      SELECT i.sale_id,
             COALESCE(ROUND(SUM(sb.qty * COALESCE(sb.unit_cost_paisa, bt.cost_paisa, 0))), 0)
               AS cogs_paisa
        FROM retail_sale_batches sb
        JOIN retail_sale_items i ON i.id = sb.sale_item_id
        LEFT JOIN stock_batches bt ON bt.id = sb.batch_id
       GROUP BY i.sale_id
    ) cogs ON cogs.sale_id = s.id
    LEFT JOIN (
      SELECT r.sale_id,
             COALESCE(SUM(ri.amount_paisa), 0) AS returns_paisa
        FROM retail_sale_returns r
        JOIN retail_sale_return_items ri ON ri.return_id = r.id
       GROUP BY r.sale_id
    ) ret ON ret.sale_id = s.id
    LEFT JOIN (
      SELECT r.sale_id,
             COALESCE(ROUND(SUM(rb.qty * COALESCE(rb.unit_cost_paisa, bt.cost_paisa, 0))), 0)
               AS cogs_returned_paisa
        FROM retail_sale_return_batches rb
        JOIN retail_sale_return_items ri ON ri.id = rb.return_item_id
        JOIN retail_sale_returns r ON r.id = ri.return_id
        LEFT JOIN stock_batches bt ON bt.id = rb.batch_id
       GROUP BY r.sale_id
    ) retb ON retb.sale_id = s.id
  )`;

function buildWhere(filters: BillProfitFilters, shift: ShiftSettings): {
  where: string;
  params: unknown[];
} {
  const params: unknown[] = [filters.from, filters.to];
  const clauses: string[] = [
    `${shiftDateSql("created_at", shift)} >= $1::date`,
    `${shiftDateSql("created_at", shift)} <= $2::date`,
  ];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    clauses.push(clause.replace("?", `$${params.length}`));
  };
  const status = filters.status ?? "completed";
  if (status === "completed" || status === "void") {
    push("status = ?", status);
  }
  if (filters.branchId) push("branch_id = ?", filters.branchId);
  if (filters.customerId) push("customer_id = ?", filters.customerId);
  if (filters.cashierId) push("cashier_user_id = ?", filters.cashierId);
  if (filters.paymentMethod) push("payment_method = ?", filters.paymentMethod);
  if (filters.q && filters.q.trim().length > 0) {
    const q = filters.q.trim();
    params.push(`${q.replace(/-/g, "").toUpperCase()}%`, `%${q}%`);
    clauses.push(
      `(UPPER(REPLACE(sale_id::text, '-', '')) LIKE $${params.length - 1}` +
        ` OR COALESCE(customer_name, walk_in_name, '') ILIKE $${params.length})`,
    );
  }
  // Profit range applies to the computed figure; void bills
  // earned nothing, so a profit filter always reads completed.
  if (filters.profitMinPaisa != null) {
    push("gross_profit_paisa >= ?", filters.profitMinPaisa);
  }
  if (filters.profitMaxPaisa != null) {
    push("gross_profit_paisa <= ?", filters.profitMaxPaisa);
  }
  return { where: clauses.join(" AND "), params };
}

function shapeRow(r: Record<string, unknown>): BillProfitRow {
  return shapeBillProfitRow(
    {
      sale_id: r.sale_id as string,
      created_at: new Date(r.created_at as string).toISOString(),
      status: r.status as string,
      payment_method: r.payment_method as string,
      payment_status: r.payment_status as string,
      customer_name: (r.customer_name as string | null) ?? null,
      cashier_name: (r.cashier_name as string | null) ?? null,
      branch_name: (r.branch_name as string | null) ?? null,
      items_count: num(r.items_count),
      units: Number(r.units),
      gross_paisa: num(r.gross_paisa),
      item_discount_paisa: num(r.item_discount_paisa),
      discount_paisa: num(r.discount_paisa),
      returns_paisa: num(r.returns_paisa),
      cogs_paisa: num(r.cogs_paisa),
      cogs_returned_paisa: num(r.cogs_returned_paisa),
    },
    billRefForSale(r.sale_id as string),
  );
}

export async function fetchBillProfit(
  client: PoolClient,
  filters: BillProfitFilters,
): Promise<BillProfitReport> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 50, 1), 200);
  const sort = filters.sort ?? "date_desc";
  const shift = await fetchShiftSettings(client);
  const { where, params } = buildWhere(filters, shift);

  // One WHERE for page + totals + export, applied over the CTE.
  const filtered = `${BILL_CTE} SELECT * FROM bills WHERE ${where}`;

  const pageRes = await client.query(
    `${filtered} ORDER BY ${SORT_SQL[sort]} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  const totalsRes = await client.query(
    `${BILL_CTE}
     SELECT COUNT(*) AS total_rows,
            COUNT(*) FILTER (WHERE status <> 'void') AS bills,
            COALESCE(SUM(items_count) FILTER (WHERE status <> 'void'), 0) AS items_count,
            COALESCE(SUM(gross_paisa) FILTER (WHERE status <> 'void'), 0) AS gross_paisa,
            COALESCE(SUM(discount_paisa) FILTER (WHERE status <> 'void'), 0) AS discount_paisa,
            COALESCE(SUM(returns_paisa) FILTER (WHERE status <> 'void'), 0) AS returns_paisa,
            COALESCE(SUM(net_sale_paisa) FILTER (WHERE status <> 'void'), 0) AS net_sale_paisa,
            COALESCE(SUM(net_cogs_paisa) FILTER (WHERE status <> 'void'), 0) AS net_cogs_paisa,
            COALESCE(SUM(gross_profit_paisa) FILTER (WHERE status <> 'void'), 0) AS gross_profit_paisa
       FROM (SELECT * FROM bills WHERE ${where}) f`,
    params,
  );
  const cashiersRes = await client.query(
    `SELECT DISTINCT s.cashier_user_id AS id, u.full_name AS name
       FROM retail_sales s
       JOIN users u ON u.id = s.cashier_user_id
      WHERE ${shiftDateSql("s.created_at", shift)} >= $1::date
        AND ${shiftDateSql("s.created_at", shift)} <= $2::date
      ORDER BY u.full_name`,
    [filters.from, filters.to],
  );

  const t = totalsRes.rows[0] ?? {};
  const netSale = num(t.net_sale_paisa ?? 0);
  const profit = num(t.gross_profit_paisa ?? 0);
  return {
    rows: pageRes.rows.map(shapeRow),
    totals: {
      bills: num(t.bills ?? 0),
      items_count: num(t.items_count ?? 0),
      gross_paisa: num(t.gross_paisa ?? 0),
      discount_paisa: num(t.discount_paisa ?? 0),
      returns_paisa: num(t.returns_paisa ?? 0),
      net_sale_paisa: netSale,
      net_cogs_paisa: num(t.net_cogs_paisa ?? 0),
      gross_profit_paisa: profit,
      margin_percent:
        netSale > 0 ? Math.round((profit / netSale) * 1000) / 10 : null,
    },
    total_rows: num(t.total_rows ?? 0),
    page,
    page_size: pageSize,
    cashiers: cashiersRes.rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
    })),
  };
}

/** Every filtered row for the export — same WHERE, same sort. */
export async function fetchBillProfitExportRows(
  client: PoolClient,
  filters: BillProfitFilters,
): Promise<{ rows: BillProfitRow[]; totals: BillProfitTotals }> {
  const sort = filters.sort ?? "date_desc";
  const shift = await fetchShiftSettings(client);
  const { where, params } = buildWhere(filters, shift);
  const res = await client.query(
    `${BILL_CTE}
     SELECT * FROM bills
     WHERE ${where}
     ORDER BY ${SORT_SQL[sort]}
     LIMIT 10000`,
    params,
  );
  const rows = res.rows.map(shapeRow);
  return { rows, totals: summarizeBillProfitTotals(rows) };
}
