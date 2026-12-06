// DB access for retail products (shared by the /api/retail/products
// routes). All queries run inside the caller's withTenant transaction,
// so RLS confines every read and write to the caller's tenant — the
// tenant_id predicates below are the codebase's usual belt on top of
// the RLS braces, never a substitute for them.
import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import type {
  ProductInput,
  ProductUnitInput,
} from "@/lib/retail-product-payload";
import { pgErrorResponse } from "@/lib/pg-errors";
import { defaultDiscountValueOf } from "@/lib/retail-schemes";
import {
  fetchProductDefaultDiscountScheme,
  fetchProductDefaultDiscountSchemes,
} from "@/lib/retail-schemes-store";

const PRODUCT_COLS =
  "id, sku, barcode, name, brand, category, department_id, is_sellable, shelf_life_days, cost_paisa, retail_price_paisa, wholesale_price_paisa, base_unit, photo_url, is_active, low_stock_alert, created_at, updated_at, " +
  // Candela C2 (170): hierarchy + supplier links, tax, stock levels,
  // notes, price date, type, attributes and flags.
  "line_item_id, subcategory_id, product_group_id, supplier_id, tax_code, " +
  "purchase_tax_percent, purchase_tax_basis, sales_tax_mode, sales_tax_percent, sales_tax_value_paisa, " +
  "optimal_stock, maximum_stock, technical_detail, internal_comments, price_effective_date, product_type, " +
  "age_group, packaging_type, cal_season, product_gender, quality, life_type, acquire_type, purchase_type, additional_attribute, " +
  "not_for_discount, allow_price_change, allow_below_cost_sale, no_barcode_print, floating_price, user_price";

const UNIT_COLS =
  "id, product_id, unit_name, factor_to_base, barcode, retail_price_paisa, wholesale_price_paisa, created_at, updated_at";

/** pg stores bigint as a string; prices are validated to at most
 *  MAX_PRICE_PAISA on write, well inside Number's exact range, so the
 *  API presents them as numbers (the menu/catalog convention). Decimal
 *  quantities (factor_to_base, qty_on_hand) stay as exact strings. */
function priceRow(row: Record<string, unknown>): Record<string, unknown> {
  for (const key of [
    "cost_paisa",
    "retail_price_paisa",
    "wholesale_price_paisa",
    "sales_tax_value_paisa",
    // Average cost is a ROUND(numeric) — pg serves it as a string.
    "average_cost_paisa",
  ]) {
    if (typeof row[key] === "string") row[key] = Number(row[key]);
  }
  return row;
}

export async function fetchProductDetail(
  client: PoolClient,
  productId: string,
) {
  const product = await client.query(
    `SELECT ${PRODUCT_COLS},
            -- (170, Candela C2 #28) Average cost: the qty-weighted
            -- cost of the batches actually on hand. NULL when there
            -- is no stock to average over — never a stored figure,
            -- so it can never go stale on a receipt.
            (SELECT CASE WHEN SUM(qty_on_hand) > 0
                    THEN ROUND(SUM(qty_on_hand * cost_paisa) / SUM(qty_on_hand))
                    ELSE NULL END
               FROM stock_batches WHERE product_id = products.id) AS average_cost_paisa,
            (SELECT name FROM suppliers WHERE id = products.supplier_id) AS supplier_name
       FROM products WHERE id = $1`,
    [productId],
  );
  if (product.rowCount === 0) return null;
  const units = await client.query(
    `SELECT ${UNIT_COLS} FROM product_units WHERE product_id = $1 ORDER BY factor_to_base, unit_name`,
    [productId],
  );
  // (171, Candela C3) Alternate barcodes ride the detail so the list,
  // the detail panel and the label sheet all see them in one load.
  const altBarcodes = await client.query(
    "SELECT id, barcode, label FROM product_barcodes WHERE product_id = $1 ORDER BY created_at",
    [productId],
  );
  // (Dec 2) The Default Discount behind the product form's field:
  // the resolved scheme's value while it is ACTIVE (an inactive
  // scheme applies nothing at the counter, so the field reads
  // blank). Shaped in scheme units; the form converts to rupees.
  const ddScheme = await fetchProductDefaultDiscountScheme(client, productId);
  const ddValue =
    ddScheme && ddScheme.is_active ? defaultDiscountValueOf(ddScheme) : null;
  return {
    ...priceRow(product.rows[0]),
    units: units.rows.map((u) => priceRow(u)),
    alt_barcodes: altBarcodes.rows.map((r) => ({
      id: r.id as string,
      barcode: r.barcode as string,
      label: (r.label as string | null) ?? null,
    })),
    default_discount:
      ddValue === null
        ? null
        : ddValue.type === "flat_off"
          ? { type: "flat_off" as const, amount_paisa: ddValue.amountPaisa }
          : { type: "percent_off" as const, percent: ddValue.percent },
  };
}

/** Batched twin of fetchProductDetail (speed train, owner Dec 6):
 *  the same per-product shape for many products in a handful of
 *  queries total (products, average costs, supplier names, units,
 *  alternate barcodes, default-discount schemes) instead of four
 *  queries PER product.
 *  The products list route ran the single read in a loop — at 49
 *  products that was ~197 queries and the slowest retail endpoint
 *  measured (0.44s); this keeps the list flat as the catalog
 *  grows. Output order follows `productIds`; a missing id yields
 *  null in its slot, exactly like the single read. */
export async function fetchProductDetails(
  client: PoolClient,
  productIds: readonly string[],
) {
  if (productIds.length === 0) return [];
  // (speed-2000, owner Dec 6) Average cost + supplier name used to
  // ride this read as correlated subqueries — one aggregate scan
  // and one PK lookup PER ROW, so the list cost grew linearly
  // with the catalog (~2000 subquery executions at 2000 products).
  // They are now two batched reads merged below: one GROUP BY
  // aggregate over the same batches, one supplier lookup by the
  // collected ids. Same figures: a product with no batches (or no
  // positive stock) still reads NULL average cost, a product with
  // no supplier still reads NULL supplier name.
  const products = await client.query(
    `SELECT ${PRODUCT_COLS} FROM products WHERE id = ANY($1)`,
    [productIds],
  );
  const avgCosts = await client.query(
    `SELECT product_id,
            CASE WHEN SUM(qty_on_hand) > 0
                 THEN ROUND(SUM(qty_on_hand * cost_paisa) / SUM(qty_on_hand))
                 ELSE NULL END AS average_cost_paisa
       FROM stock_batches WHERE product_id = ANY($1)
      GROUP BY product_id`,
    [productIds],
  );
  const avgCostByProduct = new Map<string, unknown>(
    avgCosts.rows.map((r) => [r.product_id as string, r.average_cost_paisa]),
  );
  const supplierIds = [
    ...new Set(
      products.rows
        .map((r) => r.supplier_id as string | null)
        .filter((v): v is string => !!v),
    ),
  ];
  const supplierNameById = new Map<string, string>();
  if (supplierIds.length > 0) {
    const suppliers = await client.query(
      "SELECT id, name FROM suppliers WHERE id = ANY($1)",
      [supplierIds],
    );
    for (const s of suppliers.rows) {
      supplierNameById.set(s.id as string, s.name as string);
    }
  }
  const units = await client.query(
    `SELECT ${UNIT_COLS} FROM product_units WHERE product_id = ANY($1) ORDER BY factor_to_base, unit_name`,
    [productIds],
  );
  const altBarcodes = await client.query(
    "SELECT id, product_id, barcode, label FROM product_barcodes WHERE product_id = ANY($1) ORDER BY created_at",
    [productIds],
  );
  const ddSchemes = await fetchProductDefaultDiscountSchemes(
    client,
    productIds,
  );
  const unitsByProduct = new Map<string, Record<string, unknown>[]>();
  for (const u of units.rows) {
    const list = unitsByProduct.get(u.product_id as string) ?? [];
    list.push(priceRow(u));
    unitsByProduct.set(u.product_id as string, list);
  }
  const altByProduct = new Map<
    string,
    { id: string; barcode: string; label: string | null }[]
  >();
  for (const r of altBarcodes.rows) {
    const list = altByProduct.get(r.product_id as string) ?? [];
    list.push({
      id: r.id as string,
      barcode: r.barcode as string,
      label: (r.label as string | null) ?? null,
    });
    altByProduct.set(r.product_id as string, list);
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const row of products.rows) {
    // (speed-2000) Merge the batched average-cost + supplier-name
    // reads onto the row BEFORE priceRow, exactly where the old
    // subqueries put them (priceRow still number-converts the
    // average cost string).
    byId.set(row.id as string, {
      ...row,
      average_cost_paisa: avgCostByProduct.get(row.id as string) ?? null,
      supplier_name:
        (row.supplier_id
          ? supplierNameById.get(row.supplier_id as string)
          : undefined) ?? null,
    });
  }
  return productIds.map((productId) => {
    const row = byId.get(productId);
    if (!row) return null;
    const ddScheme = ddSchemes.get(productId) ?? null;
    const ddValue =
      ddScheme && ddScheme.is_active ? defaultDiscountValueOf(ddScheme) : null;
    return {
      ...priceRow(row),
      units: unitsByProduct.get(productId) ?? [],
      alt_barcodes: altByProduct.get(productId) ?? [],
      default_discount:
        ddValue === null
          ? null
          : ddValue.type === "flat_off"
            ? { type: "flat_off" as const, amount_paisa: ddValue.amountPaisa }
            : { type: "percent_off" as const, percent: ddValue.percent },
    };
  });
}

export async function fetchProductBatches(
  client: PoolClient,
  productId: string,
) {
  const res = await client.query(
    `SELECT id, product_id, batch_no, expiry_date, qty_on_hand, cost_paisa, received_at, created_at, updated_at
       FROM stock_batches WHERE product_id = $1
      ORDER BY expiry_date NULLS LAST, received_at`,
    [productId],
  );
  return res.rows.map((b) => priceRow(b));
}

/**
 * Uniqueness pre-checks inside the caller's tenant context (RLS makes
 * other tenants' rows invisible, so a clash found here is always this
 * tenant's own). Returns a conflict descriptor, or null when clear.
 * The partial unique indexes in 036 remain the backstop for races;
 * routes map their 23505 to the same 409 via retailPgErrorResponse.
 */
export async function findProductConflict(
  client: PoolClient,
  input: ProductInput,
  excludeProductId: string | null,
): Promise<{ field: "sku" | "barcode"; value: string } | null> {
  const sku = await client.query(
    "SELECT id FROM products WHERE sku = $1 AND id <> COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)",
    [input.sku, excludeProductId],
  );
  if (sku.rowCount) return { field: "sku", value: input.sku };
  if (input.barcode) {
    const barcode = await client.query(
      "SELECT id FROM products WHERE barcode = $1 AND id <> COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)",
      [input.barcode, excludeProductId],
    );
    if (barcode.rowCount) return { field: "barcode", value: input.barcode };
    // (171, Candela C3) A primary barcode must not collide with an
    // alternate barcode either — the alternate belongs to a product,
    // even when it is this product's own (primary == alternate is a
    // duplicate on one product), so no exclusion here.
    const alt = await client.query(
      "SELECT id FROM product_barcodes WHERE barcode = $1",
      [input.barcode],
    );
    if (alt.rowCount) return { field: "barcode", value: input.barcode };
  }
  if (input.units) {
    for (const unit of input.units) {
      if (!unit.barcode) continue;
      const clash = await client.query(
        "SELECT id FROM product_units WHERE barcode = $1 AND product_id <> COALESCE($2, '00000000-0000-0000-0000-000000000000'::uuid)",
        [unit.barcode, excludeProductId],
      );
      if (clash.rowCount) return { field: "barcode", value: unit.barcode };
      // (171, Candela C3) Same cross-check against alternates.
      const altClash = await client.query(
        "SELECT id FROM product_barcodes WHERE barcode = $1",
        [unit.barcode],
      );
      if (altClash.rowCount) return { field: "barcode", value: unit.barcode };
    }
  }
  return null;
}

async function insertUnit(
  client: PoolClient,
  tenantId: string,
  productId: string,
  unit: ProductUnitInput,
): Promise<void> {
  await client.query(
    `INSERT INTO product_units
       (tenant_id, product_id, unit_name, factor_to_base, barcode, retail_price_paisa, wholesale_price_paisa)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      tenantId,
      productId,
      unit.unit_name,
      unit.factor_to_base,
      unit.barcode,
      unit.retail_price_paisa,
      unit.wholesale_price_paisa,
    ],
  );
}

export async function insertUnits(
  client: PoolClient,
  tenantId: string,
  productId: string,
  units: ProductUnitInput[],
): Promise<void> {
  for (const unit of units) {
    await insertUnit(client, tenantId, productId, unit);
  }
}

/** Replace a product's units wholesale when a PUT provides them
 *  (omitted on PUT = keep, exactly like menu item variants). */
export async function replaceUnits(
  client: PoolClient,
  tenantId: string,
  productId: string,
  input: ProductInput,
): Promise<void> {
  if (input.units === undefined) return;
  await client.query("DELETE FROM product_units WHERE product_id = $1", [
    productId,
  ]);
  await insertUnits(client, tenantId, productId, input.units);
}

/**
 * Error mapping for the retail product routes: a unique violation is
 * an honest 409 naming the clash (the pre-checks normally catch it
 * first; this is the concurrent-write backstop). Everything else
 * defers to the shared pg error mapping.
 */
export function retailPgErrorResponse(err: unknown): NextResponse | null {
  const code = (err as { code?: string } | null)?.code;
  if (code === "23505") {
    return NextResponse.json(
      {
        error: "A product or unit with this SKU or barcode already exists",
        code: "PRODUCT_ALREADY_EXISTS",
      },
      { status: 409 },
    );
  }
  return pgErrorResponse(err);
}
