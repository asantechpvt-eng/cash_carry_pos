// DB access for the Return Items Report (owner Dec 3, 2026).
// Every returned item line in the PKT business-date range, from
// all return sources:
//   - return records (retail_sale_returns + items, 173/189/192):
//     bill returns, returns carried on a new bill (mixed), and
//     bill-less manual returns — classified by sale_id /
//     new_sale_id exactly as those migrations define them;
//   - negative-qty lines stored on a bill itself
//     (retail_sale_items.qty < 0 — the counter's minus-qty
//     return line; returns nothing until such lines exist).
// Customer: the original bill's customer (bill returns), the new
// bill's customer (mixed), or — for a manual return settled
// against a khata — the customer on the credit-reversal row the
// manual return wrote (note "Manual return <no>: credit
// reversed"); NULL renders as Walking Customer in the pure core
// (lib/retail-return-items.ts). Runs inside the caller's
// withTenant transaction.
import type { PoolClient } from "pg";
import {
  summarizeReturnItems,
  type ReturnItemLineInput,
  type ReturnItemType,
} from "@/lib/retail-return-items";
import { shiftDateSql } from "@/lib/retail-shift-time";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchReturnItems(
  client: PoolClient,
  from: string,
  to: string,
  search?: string | null,
  // Premium filters (owner Dec 7, 2026): narrow to one department
  // ("general" = lines carrying no department). Manual returns
  // carry no product, so they drop out of a department view.
  departmentId?: string | null,
  branchId: string | null = null,
): Promise<ReturnType<typeof summarizeReturnItems>> {
  const records = await client.query(
    `SELECT ${shiftDateSql("r.created_at")}::text AS return_date,
            r.return_no,
            COALESCE(i.product_name, ri.product_name) AS product_name,
            COALESCE(i.unit_name, ri.unit_label) AS unit_name,
            p.department_id AS department_id,
            ri.qty,
            COALESCE(ri.rate_paisa, i.unit_price_paisa, 0) AS rate_paisa,
            ri.amount_paisa,
            COALESCE(c_orig.name, s_orig.walk_in_name,
                     c_new.name, s_new.walk_in_name,
                     c_manual.name) AS customer_name,
            CASE WHEN r.sale_id IS NULL THEN 'manual'
                 WHEN r.new_sale_id IS NOT NULL THEN 'mixed'
                 ELSE 'bill' END AS return_type,
            r.reason
       FROM retail_sale_returns r
       JOIN retail_sale_return_items ri ON ri.return_id = r.id
       LEFT JOIN retail_sale_items i ON i.id = ri.sale_item_id
       LEFT JOIN products p ON p.id = i.product_id
       LEFT JOIN retail_sales s_orig ON s_orig.id = r.sale_id
       LEFT JOIN customers c_orig ON c_orig.id = s_orig.customer_id
       LEFT JOIN retail_sales s_new ON s_new.id = r.new_sale_id
       LEFT JOIN customers c_new ON c_new.id = s_new.customer_id
       LEFT JOIN LATERAL (
         SELECT cu.name AS name
           FROM credit_transactions ct
           JOIN customers cu ON cu.id = ct.customer_id
          WHERE ct.note = 'Manual return ' || r.return_no || ': credit reversed'
          LIMIT 1
       ) c_manual ON true
      WHERE ${shiftDateSql("r.created_at")} >= $1::date
        AND ${shiftDateSql("r.created_at")} <= $2::date
        AND ($3::uuid IS NULL
             OR COALESCE(r.branch_id, s_orig.branch_id, s_new.branch_id) = $3)
      ORDER BY r.created_at, r.id, ri.created_at, ri.id`,
    [from, to, branchId],
  );

  const billLines = await client.query(
    `SELECT ${shiftDateSql("s.created_at")}::text AS return_date,
            NULL::text AS return_no,
            i.product_name,
            i.unit_name,
            p.department_id AS department_id,
            ABS(i.qty) AS qty,
            i.unit_price_paisa AS rate_paisa,
            ABS(i.line_total_paisa) AS amount_paisa,
            COALESCE(c.name, s.walk_in_name) AS customer_name,
            'bill-line' AS return_type,
            NULL::text AS reason
       FROM retail_sale_items i
       JOIN retail_sales s ON s.id = i.sale_id
       LEFT JOIN products p ON p.id = i.product_id
       LEFT JOIN customers c ON c.id = s.customer_id
      WHERE i.qty < 0
        AND s.status = 'completed'
        AND ${shiftDateSql("s.created_at")} >= $1::date
        AND ${shiftDateSql("s.created_at")} <= $2::date
        AND ($3::uuid IS NULL OR s.branch_id = $3)
      ORDER BY s.created_at, s.id, i.created_at, i.id`,
    [from, to, branchId],
  );

  const toInput = (row: Record<string, unknown>): ReturnItemLineInput => ({
    return_date: row.return_date as string,
    return_no: (row.return_no as string | null) ?? null,
    product_name: (row.product_name as string | null) ?? "—",
    unit_name: (row.unit_name as string | null) ?? null,
    qty: num(row.qty),
    rate_paisa: num(row.rate_paisa),
    amount_paisa: num(row.amount_paisa),
    customer_name: (row.customer_name as string | null) ?? null,
    return_type: row.return_type as ReturnItemType,
    reason: (row.reason as string | null) ?? null,
    department_id: (row.department_id as string | null) ?? null,
  });

  let inputs: ReturnItemLineInput[] = [
    ...records.rows.map(toInput),
    ...billLines.rows.map(toInput),
  ].sort((a, b) =>
    a.return_date === b.return_date
      ? (a.return_no ?? "").localeCompare(b.return_no ?? "")
      : a.return_date.localeCompare(b.return_date),
  );

  // Premium department filter ("general" = no department).
  const dept = departmentId ?? null;
  if (dept === "general") {
    inputs = inputs.filter((l) => (l.department_id ?? null) === null);
  } else if (dept) {
    inputs = inputs.filter((l) => l.department_id === dept);
  }

  const q = (search ?? "").trim().toLowerCase();
  if (q) {
    inputs = inputs.filter((l) => l.product_name.toLowerCase().includes(q));
  }
  return summarizeReturnItems(inputs);
}
