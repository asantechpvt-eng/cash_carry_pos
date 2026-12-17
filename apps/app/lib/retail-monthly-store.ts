// DB access for the retail monthly sales/profit report (Phase 5).
// Fetches the year's sales + lines once and hands them to the pure
// aggregation in lib/retail-monthly.ts. Days are Asia/Karachi
// calendar days of retail_sales.created_at (the day-close rule).
import type { PoolClient } from "pg";
import {
  computeMonthlySalesProfit,
  type MonthlyItemRow,
  type MonthlyRow,
  type MonthlySaleRow,
} from "@/lib/retail-monthly";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchMonthlySalesProfit(
  client: PoolClient,
  year: number,
  branchId: string | null = null,
): Promise<MonthlyRow[]> {
  const salesRes = await client.query(
    `SELECT ${shiftDateSql("created_at")}::text AS day,
            status, total_paisa
       FROM retail_sales
      WHERE to_char(created_at AT TIME ZONE 'Asia/Karachi', 'YYYY') = $1
        AND ($2::uuid IS NULL OR branch_id = $2)`,
    [String(year), branchId],
  );
  const sales: MonthlySaleRow[] = salesRes.rows.map((r) => ({
    date: String(r.day).slice(0, 10),
    status: r.status as string,
    total_paisa: num(r.total_paisa),
  }));
  const itemsRes = await client.query(
    `SELECT i.base_qty, COALESCE(i.cost_paisa, p.cost_paisa, 0) AS cost_paisa,
            ${shiftDateSql("s.created_at")}::text AS day
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE s.status = 'completed'
        AND to_char(s.created_at AT TIME ZONE 'Asia/Karachi', 'YYYY') = $1
        AND ($2::uuid IS NULL OR s.branch_id = $2)`,
    [String(year), branchId],
  );
  const items: MonthlyItemRow[] = itemsRes.rows.map((r) => ({
    date: String(r.day).slice(0, 10),
    base_qty: num(r.base_qty),
    cost_paisa: num(r.cost_paisa ?? 0),
  }));
  return computeMonthlySalesProfit({ sales, items, year });
}
