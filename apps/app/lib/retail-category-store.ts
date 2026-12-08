// DB access for retail product categories (Xona full-parity,
// Nov 2026). Categories are DERIVED from the products that carry
// them — there is no categories table (see lib/retail-categories.ts
// for why) — so the list is one GROUP BY over the catalog plus the
// stock on hand, and rename is a bulk UPDATE of the products
// carrying the old name.
import type { PoolClient } from "pg";
import {
  categoryLabel,
  type RetailCategoryRow,
} from "@/lib/retail-categories";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchCategorySummary(
  client: PoolClient,
): Promise<RetailCategoryRow[]> {
  // (speed round 2) Aggregate by category in SQL — the old shape
  // returned one row per product (46,817) and aggregated in JS.
  // Same figures: product count, stock qty, stock value at cost
  // and at retail (per-product qty x price, as aggregateCategories).
  const res = await client.query(
    `SELECT TRIM(COALESCE(category, '')) AS category,
            COUNT(*)::int AS product_count,
            ROUND(COALESCE(SUM(stock_qty), 0) * 1000) / 1000 AS stock_qty,
            COALESCE(SUM(ROUND(stock_qty * cost_paisa)), 0) AS stock_value_paisa,
            COALESCE(SUM(ROUND(stock_qty * retail_price_paisa)), 0) AS retail_value_paisa
       FROM (
         SELECT p.category, p.cost_paisa, p.retail_price_paisa,
                COALESCE(SUM(b.qty_on_hand), 0) AS stock_qty
           FROM products p
           LEFT JOIN stock_batches b ON b.product_id = p.id
          WHERE p.is_active = true
          GROUP BY p.id, p.category, p.cost_paisa, p.retail_price_paisa
       ) per_product
      GROUP BY TRIM(COALESCE(category, ''))
      ORDER BY (TRIM(COALESCE(category, '')) = ''), TRIM(COALESCE(category, ''))`,
  );
  return res.rows.map((r) => {
    const category = r.category as string;
    const cost = Math.round(num(r.stock_value_paisa));
    const retail = Math.round(num(r.retail_value_paisa));
    return {
      category,
      label: categoryLabel(category),
      product_count: Number(r.product_count),
      stock_qty: num(r.stock_qty),
      cost_value_paisa: cost,
      retail_value_paisa: retail,
      profit_value_paisa: retail - cost,
    };
  });
}

/**
 * Rename a category: every active AND inactive product carrying
 * the old name takes the new one (a category is a property of the
 * product, not of its active flag). `from` "" is the uncategorised
 * set (NULL or blank category); `to` "" clears the name back to
 * NULL. Returns how many products moved — 0 means the old name
 * does not exist.
 */
export async function renameRetailCategory(
  client: PoolClient,
  args: { from: string; to: string },
): Promise<{ updated: number }> {
  const res = await client.query(
    `UPDATE products
        SET category = NULLIF($2, ''), updated_at = now()
      WHERE COALESCE(NULLIF(TRIM(category), ''), '') = $1`,
    [args.from, args.to],
  );
  return { updated: res.rowCount ?? 0 };
}
