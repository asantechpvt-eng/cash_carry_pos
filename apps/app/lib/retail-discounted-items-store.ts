// DB access for the discounted-items detail (190, Candela
// completion T7 — Candela J23). Completed sale LINES in the
// PKT business-date range (the same range rule as the
// salesperson report) whose stored per-line discount is above
// zero, with the bill's cashier; the pure core
// (lib/retail-discounted-items.ts) shapes the report. Runs
// inside the caller's withTenant transaction.
import type { PoolClient } from "pg";
import {
  summarizeDiscountedItems,
  type DiscountedItemLineInput,
} from "@/lib/retail-discounted-items";

const PKT_DATE = `(s.created_at AT TIME ZONE 'Asia/Karachi')::date`;

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchDiscountedItems(
  client: PoolClient,
  from: string,
  to: string,
): Promise<ReturnType<typeof summarizeDiscountedItems>> {
  const res = await client.query(
    `SELECT s.id AS sale_id,
            s.sale_date::text AS sale_date,
            u.full_name AS cashier_name,
            i.product_name, i.unit_name,
            i.qty, i.unit_price_paisa,
            -- (194, owner Dec 3) TOTAL line discount (manual +
            -- scheme/Default-Discount) + fully-net line total,
            -- so a Default-Discount line lists here with the
            -- same figure the slip's DISC. column prints.
            (i.discount_paisa + i.scheme_discount_paisa) AS discount_paisa,
            (i.line_total_paisa - i.scheme_discount_paisa) AS line_total_paisa
       FROM retail_sales s
       JOIN retail_sale_items i ON i.sale_id = s.id
       LEFT JOIN users u ON u.id = s.cashier_user_id
      WHERE s.status = 'completed'
        AND (i.discount_paisa + i.scheme_discount_paisa) > 0
        AND (${PKT_DATE}) >= $1::date AND (${PKT_DATE}) <= $2::date
      ORDER BY s.created_at, s.id, i.created_at, i.id`,
    [from, to],
  );
  const inputs: DiscountedItemLineInput[] = res.rows.map((row) => ({
    sale_id: row.sale_id as string,
    sale_date: row.sale_date as string,
    cashier_name: (row.cashier_name as string | null) ?? null,
    product_name: row.product_name as string,
    unit_name: (row.unit_name as string | null) ?? null,
    qty: num(row.qty),
    unit_price_paisa: num(row.unit_price_paisa),
    discount_paisa: num(row.discount_paisa),
    line_total_paisa: num(row.line_total_paisa),
  }));
  return summarizeDiscountedItems(inputs);
}
