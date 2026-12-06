// DB access for retail product categories (Xona full-parity,
// Nov 2026). Categories are DERIVED from the products that carry
// them — there is no categories table (see lib/retail-categories.ts
// for why) — so the list is one GROUP BY over the catalog plus the
// stock on hand, and rename is a bulk UPDATE of the products
// carrying the old name.
import type { PoolClient } from "pg";
import {
  aggregateCategories,
  type CategoryProductRow,
  type RetailCategoryRow,
} from "@/lib/retail-categories";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export async function fetchCategorySummary(
  client: PoolClient,
): Promise<RetailCategoryRow[]> {
  const res = await client.query(
    `SELECT p.category,
            COALESCE(SUM(b.qty_on_hand), 0) AS stock_qty,
            p.cost_paisa, p.retail_price_paisa
       FROM products p
       LEFT JOIN stock_batches b ON b.product_id = p.id
      WHERE p.is_active = true
      GROUP BY p.id, p.category, p.cost_paisa, p.retail_price_paisa
      ORDER BY p.category NULLS LAST`,
  );
  const rows: CategoryProductRow[] = res.rows.map((r) => ({
    category: (r.category as string | null) ?? null,
    stock_qty: num(r.stock_qty),
    cost_paisa: num(r.cost_paisa),
    retail_price_paisa: num(r.retail_price_paisa),
  }));
  return aggregateCategories(rows);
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
