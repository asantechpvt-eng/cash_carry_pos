// DB access for the FBR / PRA invoice-wise sales tax reports
// (owner Dec 9, 2026, Nimbus copy 5/5). Runs inside the caller's
// withTenant transaction (RLS confines reads to the tenant).
//
// One row per COMPLETED bill whose stored tax_authority label
// matches the report (FBR or PRA). Every figure is the tax stored
// on the bill at sale time (066) — never recomputed from today's
// settings, never invented: GST-off bills carry tax_paisa 0 and
// show Rs 0. Voided bills are excluded (their tax was never
// collected). Returns are NOT netted here: a return stores no tax
// split, so netting would invent figures — the screen says so and
// points at the returns / bill-audit reports. Server-paged; the
// page, totals and export share one WHERE so they always tie.
import type { PoolClient } from "pg";
import {
  shapeTaxReportRow,
  summarizeTaxReportRows,
  type TaxBillFilter,
  type TaxReportAuthority,
  type TaxReportRow,
  type TaxReportTotals,
} from "@/lib/retail-tax-report";
import { billRefForSale } from "@/lib/retail-receipt";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface TaxReportFilters {
  authority: TaxReportAuthority;
  from: string;
  to: string;
  branchId?: string | null;
  billFilter?: TaxBillFilter;
  paymentMethod?: string | null;
  q?: string | null;
  page?: number;
  pageSize?: number;
}

export interface TaxReportResult {
  rows: TaxReportRow[];
  totals: TaxReportTotals;
  total_rows: number;
  page: number;
  page_size: number;
}

const BILLS_CTE = `
  WITH bills AS (
    SELECT
      s.id AS sale_id,
      s.created_at,
      s.branch_id,
      b.name AS branch_name,
      COALESCE(c.name, s.walk_in_name) AS buyer_name,
      u.full_name AS cashier_name,
      s.payment_method,
      s.tax_rate_percent,
      s.tax_inclusive,
      s.tax_paisa,
      s.total_paisa
      FROM retail_sales s
      LEFT JOIN branches b ON b.id = s.branch_id
      LEFT JOIN customers c ON c.id = s.customer_id
      LEFT JOIN users u ON u.id = s.cashier_user_id
     WHERE s.status = 'completed'
       AND s.tax_authority = $1
  )`;

function buildWhere(filters: TaxReportFilters): {
  where: string;
  params: unknown[];
} {
  const params: unknown[] = [filters.authority, filters.from, filters.to];
  const clauses: string[] = [
    `${shiftDateSql("created_at")} >= $2::date`,
    `${shiftDateSql("created_at")} <= $3::date`,
  ];
  const push = (clause: string, value: unknown) => {
    params.push(value);
    clauses.push(clause.replace("?", `$${params.length}`));
  };
  if (filters.branchId) push("branch_id = ?", filters.branchId);
  if (filters.billFilter === "taxed") clauses.push("tax_paisa > 0");
  if (filters.billFilter === "untaxed") clauses.push("tax_paisa = 0");
  if (filters.paymentMethod) push("payment_method = ?", filters.paymentMethod);
  if (filters.q && filters.q.trim().length > 0) {
    const q = filters.q.trim();
    params.push(`${q.replace(/-/g, "").toUpperCase()}%`, `%${q}%`);
    clauses.push(
      `(UPPER(REPLACE(sale_id::text, '-', '')) LIKE $${params.length - 1}` +
        ` OR COALESCE(buyer_name, '') ILIKE $${params.length})`,
    );
  }
  return { where: clauses.join(" AND "), params };
}

function shapeRow(r: Record<string, unknown>): TaxReportRow {
  return shapeTaxReportRow({
    sale_id: r.sale_id as string,
    invoice_no: billRefForSale(r.sale_id as string),
    invoice_at: new Date(r.created_at as string).toISOString(),
    buyer_name: (r.buyer_name as string | null) ?? null,
    branch_id: (r.branch_id as string | null) ?? null,
    branch_name: (r.branch_name as string | null) ?? null,
    cashier_name: (r.cashier_name as string | null) ?? null,
    payment_method: r.payment_method as string,
    tax_rate_percent: r.tax_rate_percent as number | string,
    tax_inclusive: r.tax_inclusive === true,
    tax_paisa: r.tax_paisa as number | string,
    total_paisa: r.total_paisa as number | string,
  });
}

export async function fetchTaxReport(
  client: PoolClient,
  filters: TaxReportFilters,
): Promise<TaxReportResult> {
  const page = Math.max(filters.page ?? 1, 1);
  const pageSize = Math.min(Math.max(filters.pageSize ?? 50, 1), 200);
  const { where, params } = buildWhere(filters);
  const filtered = `${BILLS_CTE} SELECT * FROM bills WHERE ${where}`;

  const pageRes = await client.query(
    `${filtered} ORDER BY created_at DESC, sale_id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, (page - 1) * pageSize],
  );
  const totalsRes = await client.query(
    `${BILLS_CTE}
     SELECT COUNT(*) AS bills,
            COUNT(*) FILTER (WHERE tax_paisa > 0) AS taxed_bills,
            COUNT(*) FILTER (WHERE tax_paisa = 0) AS untaxed_bills,
            COALESCE(SUM(total_paisa - tax_paisa), 0) AS taxable_paisa,
            COALESCE(SUM(tax_paisa), 0) AS tax_paisa,
            COALESCE(SUM(total_paisa), 0) AS total_paisa
       FROM (SELECT * FROM bills WHERE ${where}) f`,
    params,
  );
  const t = totalsRes.rows[0] ?? {};
  const totals: TaxReportTotals = {
    bills: num(t.bills ?? 0),
    taxed_bills: num(t.taxed_bills ?? 0),
    untaxed_bills: num(t.untaxed_bills ?? 0),
    taxable_paisa: num(t.taxable_paisa ?? 0),
    tax_paisa: num(t.tax_paisa ?? 0),
    total_paisa: num(t.total_paisa ?? 0),
  };
  return {
    rows: pageRes.rows.map(shapeRow),
    totals,
    total_rows: totals.bills,
    page,
    page_size: pageSize,
  };
}

/** Every filtered row for the download — same WHERE as the screen,
 *  so the file can never disagree with it. */
export async function fetchTaxReportExportRows(
  client: PoolClient,
  filters: TaxReportFilters,
): Promise<{ rows: TaxReportRow[]; totals: TaxReportTotals }> {
  const { where, params } = buildWhere(filters);
  const res = await client.query(
    `${BILLS_CTE}
     SELECT * FROM bills WHERE ${where}
     ORDER BY created_at DESC, sale_id DESC
     LIMIT 10000`,
    params,
  );
  const rows = res.rows.map(shapeRow);
  return { rows, totals: summarizeTaxReportRows(rows) };
}
