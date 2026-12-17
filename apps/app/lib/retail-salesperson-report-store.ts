// DB access for Sales by Salesperson (188, Candela completion
// T5 — Candela C-11/C-12 equivalent). Completed sale LINES in
// the PKT business-date range (the same range rule as H /
// customer-sales), each with its own salesperson (SP Code) and
// the bill's salesperson; the pure core
// (lib/retail-salesperson-report.ts) applies the combined rule.
// Runs inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  summarizeSalespersonSales,
  type SalespersonSaleLineInput,
} from "@/lib/retail-salesperson-report";
import { shiftDateSql } from "@/lib/retail-shift-time";

const PKT_DATE = shiftDateSql("s.created_at");

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchSalespersonSales(
  client: PoolClient,
  from: string,
  to: string,
  // Nimbus filter (owner Dec 7, 2026): narrow to lines in one
  // department ("general" = lines carrying no department).
  opts?: { departmentId?: string | null; branchId?: string | null },
): Promise<ReturnType<typeof summarizeSalespersonSales>> {
  const deptSql =
    opts?.departmentId === "general"
      ? ` AND i.department_id IS NULL`
      : opts?.departmentId
        ? ` AND i.department_id = $4`
        : "";
  const res = await client.query(
    `SELECT s.id AS sale_id,
            i.salesperson_id AS line_sp_id,
            lsp.name AS line_sp_name, lsp.code AS line_sp_code,
            s.salesperson_id AS bill_sp_id,
            COALESCE(bsp.name, s.salesperson_name) AS bill_sp_name,
            bsp.code AS bill_sp_code,
            i.qty,
            -- (194, owner Dec 3) Fully-net line total + TOTAL line
            -- discount (manual + scheme), so gross = net + discount
            -- stays the true gross and the report's discount figure
            -- matches the slip's DISC. column.
            (i.line_total_paisa - i.scheme_discount_paisa) AS line_total_paisa,
            (i.discount_paisa + i.scheme_discount_paisa) AS discount_paisa
       FROM retail_sales s
       JOIN retail_sale_items i ON i.sale_id = s.id
       LEFT JOIN retail_salespersons lsp ON lsp.id = i.salesperson_id
       LEFT JOIN retail_salespersons bsp ON bsp.id = s.salesperson_id
      WHERE s.status = 'completed'
        AND (${PKT_DATE}) >= $1::date AND (${PKT_DATE}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)${deptSql}
      ORDER BY s.created_at, s.id, i.created_at, i.id`,
    [from, to, opts?.branchId ?? null, opts?.departmentId && opts.departmentId !== "general" ? opts.departmentId : null],
  );
  const inputs: SalespersonSaleLineInput[] = res.rows.map((row) => ({
    sale_id: row.sale_id as string,
    line_salesperson_id: (row.line_sp_id as string | null) ?? null,
    line_salesperson_name: (row.line_sp_name as string | null) ?? null,
    line_salesperson_code: (row.line_sp_code as string | null) ?? null,
    bill_salesperson_id: (row.bill_sp_id as string | null) ?? null,
    bill_salesperson_name: (row.bill_sp_name as string | null) ?? null,
    bill_salesperson_code: (row.bill_sp_code as string | null) ?? null,
    qty: num(row.qty),
    line_total_paisa: num(row.line_total_paisa),
    discount_paisa: num(row.discount_paisa),
  }));
  return summarizeSalespersonSales(inputs);
}
