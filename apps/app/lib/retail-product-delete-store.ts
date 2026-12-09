// Permanent product delete (owner order Dec 8, 2026 ~19:37 PKT:
// "products delete ka option add kro product permanent b del kr
// skyn or stock sy b" + "inactive ka option h but ham ny delete ka
// b option add krna h").
//
// Inactive (is_active = false, the plain DELETE verb) stays as it
// was. This store is the PERMANENT delete: the product row, its
// stock batches in every branch, pack units, barcodes,
// branch/customer prices, price tiers, BOM rows and its
// default-discount scheme all go for good.
//
// History is preserved, never rewritten: migration 208 turned
// every history reference (sale items, GRN items, returns,
// adjustments, count lines, transfers, purchase orders, opening
// lines, assemblies, sale/return batch records) into
// ON DELETE SET NULL with name/sku/cost snapshots. The delete
// transaction first stamps those snapshots for this product's
// rows (covering rows created after the migration), then deletes
// the product — old bills keep their lines and totals exactly,
// COGS/profit keep the snapshot cost, reports keep their rows.
//
// Bakery production tables keep RESTRICT FKs: if any bakery row
// references the product or its batches the delete is refused
// with a clear message (use Inactive) instead of an FK error.
// A retail tenant never has those rows.
//
// All queries run inside the caller's withTenant transaction, so
// RLS confines every row to the caller's tenant.
import type { PoolClient } from "pg";

function num(value: unknown): number {
  return typeof value === "string" ? Number(value) : (value as number);
}

export interface ProductDeletePreview {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  base_unit: string;
  is_active: boolean;
  stock_qty: number;
  stock_value_paisa: number;
  batch_count: number;
  branches: { branch_name: string; qty: number; value_paisa: number }[];
  sale_lines: number;
  grn_lines: number;
  schemes: number;
  /** Bakery production rows that block a permanent delete. */
  bakery_blockers: number;
}

// Bakery tables whose FKs stay RESTRICT (migration 208). A product
// used by bakery production cannot be permanently deleted.
export const BAKERY_BLOCKERS: { table: string; column: string }[] = [
  { table: "bakery_recipes", column: "finished_product_id" },
  { table: "bakery_recipe_lines", column: "ingredient_product_id" },
  { table: "bakery_production_order_items", column: "ingredient_product_id" },
  { table: "bakery_production_consumption", column: "ingredient_product_id" },
  { table: "bakery_advance_order_items", column: "product_id" },
  { table: "bakery_bake_plan_lines", column: "finished_product_id" },
  { table: "bakery_leftover_writeoffs", column: "product_id" },
  { table: "bakery_department_stock_movements", column: "product_id" },
  { table: "bakery_demand_lines", column: "raw_material_product_id" },
  { table: "bakery_demand_template_lines", column: "raw_material_product_id" },
];

async function countBakeryBlockers(
  client: PoolClient,
  productId: string,
): Promise<number> {
  const existing = await client.query(
    `SELECT c.relname AS table_name
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND c.relname = ANY($1)`,
    [BAKERY_BLOCKERS.map((b) => b.table)],
  );
  const present = new Set(existing.rows.map((r) => r.table_name as string));
  let total = 0;
  for (const blocker of BAKERY_BLOCKERS) {
    if (!present.has(blocker.table)) continue;
    const res = await client.query(
      `SELECT count(*)::int AS n FROM ${blocker.table} WHERE ${blocker.column} = $1`,
      [productId],
    );
    total += Number(res.rows[0].n);
  }
  // Batch-level bakery references (consumption / write-offs /
  // department movements point at batches with RESTRICT too).
  const batchBlockers = [
    "bakery_production_consumption",
    "bakery_leftover_writeoffs",
    "bakery_department_stock_movements",
  ].filter((t) => present.has(t));
  for (const table of batchBlockers) {
    const res = await client.query(
      `SELECT count(*)::int AS n FROM ${table} t
         JOIN stock_batches b ON b.id = t.batch_id
        WHERE b.product_id = $1`,
      [productId],
    );
    total += Number(res.rows[0].n);
  }
  return total;
}

export async function fetchProductDeletePreview(
  client: PoolClient,
  productId: string,
): Promise<ProductDeletePreview | null> {
  const product = await client.query(
    `SELECT id, name, sku, barcode, base_unit, is_active
       FROM products WHERE id = $1`,
    [productId],
  );
  if (product.rowCount === 0) return null;
  const p = product.rows[0];

  const stock = await client.query(
    `SELECT COALESCE(SUM(qty_on_hand), 0) AS qty,
            COALESCE(SUM(ROUND(qty_on_hand * cost_paisa)), 0) AS value_paisa,
            count(*)::int AS batches
       FROM stock_batches WHERE product_id = $1`,
    [productId],
  );
  const branches = await client.query(
    `SELECT COALESCE(br.name, 'No branch') AS branch_name,
            COALESCE(SUM(b.qty_on_hand), 0) AS qty,
            COALESCE(SUM(ROUND(b.qty_on_hand * b.cost_paisa)), 0) AS value_paisa
       FROM stock_batches b
       LEFT JOIN stock_locations loc ON loc.id = b.location_id
       LEFT JOIN branches br ON br.id = loc.branch_id
      WHERE b.product_id = $1
      GROUP BY COALESCE(br.name, 'No branch')
      ORDER BY branch_name`,
    [productId],
  );
  const history = await client.query(
    `SELECT
       (SELECT count(*)::int FROM retail_sale_items WHERE product_id = $1) AS sale_lines,
       (SELECT count(*)::int FROM retail_grn_items WHERE product_id = $1) AS grn_lines,
       (SELECT count(*)::int FROM retail_schemes WHERE config->>'productId' = $1::text) AS schemes`,
    [productId],
  );

  return {
    id: p.id as string,
    name: p.name as string,
    sku: p.sku as string,
    barcode: (p.barcode as string | null) ?? null,
    base_unit: p.base_unit as string,
    is_active: p.is_active === true,
    stock_qty: num(stock.rows[0].qty),
    stock_value_paisa: num(stock.rows[0].value_paisa),
    batch_count: Number(stock.rows[0].batches),
    branches: branches.rows.map((r) => ({
      branch_name: r.branch_name as string,
      qty: num(r.qty),
      value_paisa: num(r.value_paisa),
    })),
    sale_lines: Number(history.rows[0].sale_lines),
    grn_lines: Number(history.rows[0].grn_lines),
    schemes: Number(history.rows[0].schemes),
    bakery_blockers: await countBakeryBlockers(client, productId),
  };
}

export type ProductDeleteOutcome =
  | { status: "missing" }
  | { status: "blocked"; bakeryBlockers: number; preview: ProductDeletePreview }
  | { status: "deleted"; preview: ProductDeletePreview; schemesRemoved: number };

/**
 * Permanently delete one product inside the caller's transaction.
 * Snapshots are stamped first, schemes removed, then the product
 * row is deleted (owned rows cascade, history detaches to NULL).
 */
export async function deleteProductPermanently(
  client: PoolClient,
  productId: string,
): Promise<ProductDeleteOutcome> {
  const locked = await client.query(
    `SELECT id, name, sku, cost_paisa FROM products WHERE id = $1 FOR UPDATE`,
    [productId],
  );
  if (locked.rowCount === 0) return { status: "missing" };
  const { name, sku, cost_paisa: costPaisa } = locked.rows[0] as {
    name: string;
    sku: string;
    cost_paisa: number;
  };

  const preview = await fetchProductDeletePreview(client, productId);
  if (!preview) return { status: "missing" };
  if (preview.bakery_blockers > 0) {
    return {
      status: "blocked",
      bakeryBlockers: preview.bakery_blockers,
      preview,
    };
  }

  // 1. Stamp history snapshots for this product's rows (rows made
  //    after migration 208 have NULL snapshots until now).
  await client.query(
    `UPDATE retail_sale_items
        SET product_sku = COALESCE(product_sku, $2),
            cost_paisa = COALESCE(cost_paisa, $3)
      WHERE product_id = $1`,
    [productId, sku, costPaisa],
  );
  await client.query(
    `UPDATE retail_sale_batches sb
        SET unit_cost_paisa = b.cost_paisa
       FROM stock_batches b
      WHERE b.id = sb.batch_id AND b.product_id = $1
        AND sb.unit_cost_paisa IS NULL`,
    [productId],
  );
  await client.query(
    `UPDATE retail_sale_return_batches rb
        SET unit_cost_paisa = b.cost_paisa
       FROM stock_batches b
      WHERE b.id = rb.batch_id AND b.product_id = $1
        AND rb.unit_cost_paisa IS NULL`,
    [productId],
  );
  const nameStamps: [string, string][] = [
    ["retail_grn_items", "product_id"],
    ["retail_opening_stock_lines", "product_id"],
    ["retail_assembly_lines", "component_product_id"],
    ["retail_assembly_allocations", "component_product_id"],
  ];
  for (const [table, column] of nameStamps) {
    await client.query(
      `UPDATE ${table} SET product_name = COALESCE(product_name, $2)
        WHERE ${column} = $1`,
      [productId, name],
    );
  }
  const nameSkuStamps: [string, string][] = [
    ["retail_stock_adjustments", "product_id"],
    ["stock_transfer_items", "product_id"],
    ["retail_purchase_order_items", "product_id"],
    ["retail_assemblies", "product_id"],
  ];
  for (const [table, column] of nameSkuStamps) {
    await client.query(
      `UPDATE ${table}
          SET product_name = COALESCE(product_name, $2),
              product_sku = COALESCE(product_sku, $3)
        WHERE ${column} = $1`,
      [productId, name, sku],
    );
  }
  await client.query(
    `UPDATE retail_stock_count_lines
        SET product_name = COALESCE(product_name, $2),
            product_sku = COALESCE(product_sku, $3),
            cost_paisa = COALESCE(cost_paisa, $4)
      WHERE product_id = $1`,
    [productId, name, sku, costPaisa],
  );
  await client.query(
    `UPDATE retail_purchase_return_lines
        SET product_name = COALESCE(product_name, $2),
            product_sku = COALESCE(product_sku, $3)
      WHERE product_id = $1`,
    [productId, name, sku],
  );

  // 2. Schemes: the product's own schemes (default discount etc.)
  //    go; bundle schemes lose this product's line, and a bundle
  //    left with no lines goes too.
  const ownSchemes = await client.query(
    `DELETE FROM retail_schemes WHERE config->>'productId' = $1::text`,
    [productId],
  );
  let schemesRemoved = ownSchemes.rowCount ?? 0;
  const bundles = await client.query(
    `SELECT id, config FROM retail_schemes
      WHERE config->'lines' @> $1::jsonb`,
    [JSON.stringify([{ productId }])],
  );
  for (const row of bundles.rows) {
    const config = (row.config ?? {}) as {
      lines?: { productId: string; qty: number }[];
      [key: string]: unknown;
    };
    const lines = (config.lines ?? []).filter((l) => l.productId !== productId);
    if (lines.length === 0) {
      await client.query(`DELETE FROM retail_schemes WHERE id = $1`, [row.id]);
      schemesRemoved += 1;
    } else {
      await client.query(
        `UPDATE retail_schemes SET config = $2, updated_at = now() WHERE id = $1`,
        [row.id, JSON.stringify({ ...config, lines })],
      );
    }
  }

  // 3. The product itself. Owned rows cascade (units, batches in
  //    every branch, barcodes, branch/customer prices, tiers,
  //    BOM); history rows detach to NULL with snapshots kept.
  await client.query(`DELETE FROM products WHERE id = $1`, [productId]);

  return { status: "deleted", preview, schemesRemoved };
}
