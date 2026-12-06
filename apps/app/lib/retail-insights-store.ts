// DB access for the retail sales insights report (Wave 2 h7).
// Fetches the window's sales + items once and hands them to the pure
// aggregation in lib/retail-insights.ts. Days are Asia/Karachi
// calendar days of retail_sales.created_at (the day-close rule).
import type { PoolClient } from "pg";
import {
  applyDailyUnits,
  computeSalesInsights,
  dateWindow,
  type InsightItemRow,
  type InsightSaleRow,
  type SalesInsights,
} from "@/lib/retail-insights";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

function todayInTenantTz(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export async function fetchSalesInsights(
  client: PoolClient,
  days: number,
): Promise<SalesInsights> {
  const endDate = todayInTenantTz();
  const dates = dateWindow(endDate, days);
  const from = dates[0];
  const salesRes = await client.query(
    `SELECT (created_at AT TIME ZONE 'Asia/Karachi')::date::text AS day,
            counter_no, status, total_paisa
       FROM retail_sales
      WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date`,
    [from, endDate],
  );
  const sales: InsightSaleRow[] = salesRes.rows.map((r) => ({
    date: String(r.day).slice(0, 10),
    counter_no: num(r.counter_no),
    status: r.status as string,
    total_paisa: num(r.total_paisa),
  }));
  const itemsRes = await client.query(
    `SELECT i.product_id, i.product_name, p.category AS category,
            i.base_qty, i.line_total_paisa,
            (s.created_at AT TIME ZONE 'Asia/Karachi')::date::text AS day
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
      WHERE s.status = 'completed'
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date >= $1::date
        AND (s.created_at AT TIME ZONE 'Asia/Karachi')::date <= $2::date`,
    [from, endDate],
  );
  const items: InsightItemRow[] = itemsRes.rows.map((r) => ({
    product_id: r.product_id as string,
    product_name: r.product_name as string,
    category: (r.category as string | null) ?? null,
    qty: num(r.base_qty),
    line_total_paisa: num(r.line_total_paisa),
  }));
  const insights = computeSalesInsights({ sales, items, endDate, days });
  const dailyUnits = itemsRes.rows.map((r) => ({
    date: String(r.day).slice(0, 10),
    qty: num(r.base_qty),
  }));
  return { ...insights, trend: applyDailyUnits(insights.trend, dailyUnits) };
}
