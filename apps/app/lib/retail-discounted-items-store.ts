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
import { shiftDateSql } from "@/lib/retail-shift-time";

const PKT_DATE = shiftDateSql("s.created_at");

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchDiscountedItems(
  client: PoolClient,
  from: string,
  to: string,
  // Premium filters (owner Dec 7, 2026): narrow to one department.
  // Lines whose product is unknown drop out of a department view
  // (they carry no department to match).
  departmentId?: string | null,
  // Nimbus filter (owner Dec 7, 2026): narrow to one item.
  productId?: string | null,
  branchId: string | null = null,
): Promise<ReturnType<typeof summarizeDiscountedItems>> {
  const dept = departmentId ?? null;
  const values: unknown[] = [from, to, branchId];
  let deptClause = "";
  if (dept === "general") {
    deptClause = " AND p.department_id IS NULL";
  } else if (dept) {
    values.push(dept);
    deptClause = ` AND p.department_id = $${values.length}`;
  }
  // Nimbus filter (owner Dec 7, 2026): one item — so the download
  // matches the screen when an item is picked.
  let productClause = "";
  if (productId) {
    values.push(productId);
    productClause = ` AND i.product_id = $${values.length}`;
  }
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
            (i.line_total_paisa - i.scheme_discount_paisa) AS line_total_paisa,
            -- (Dec 9, migration 214) The scheme behind the saving;
            -- older bills fall back to the bill's recorded scheme
            -- names so the report never shows a blank scheme.
            COALESCE(i.scheme_name, (
              SELECT string_agg(DISTINCT ss.scheme_name, ', ')
                FROM retail_sale_schemes ss WHERE ss.sale_id = s.id
            )) AS scheme_name
       FROM retail_sales s
       JOIN retail_sale_items i ON i.sale_id = s.id
       LEFT JOIN products p ON p.id = i.product_id
       LEFT JOIN users u ON u.id = s.cashier_user_id
      WHERE s.status = 'completed'
        AND ((i.discount_paisa + i.scheme_discount_paisa) > 0
             -- (Dec 9) A Buy X Get Y free line (Rs 0, scheme named)
             -- lists too, so free units are visible in the report.
             OR (i.unit_price_paisa = 0 AND i.scheme_name IS NOT NULL))
        AND (${PKT_DATE}) >= $1::date AND (${PKT_DATE}) <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)${deptClause}${productClause}
      ORDER BY s.created_at, s.id, i.created_at, i.id`,
    values,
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
    scheme_name: (row.scheme_name as string | null) ?? null,
  }));
  return summarizeDiscountedItems(inputs);
}
