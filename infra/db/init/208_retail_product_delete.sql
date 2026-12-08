-- ============================================================================
-- AsanTech POS — 208: Permanent product delete (owner order Dec 8,
-- 2026 ~19:37 PKT: "products delete ka option add kro product
-- permanent b del kr skyn or stock sy b" + "inactive ka option h but
-- ham ny delete ka b option add krna h")
-- ============================================================================
-- Inactive (is_active = false) already existed. The owner wants a
-- real DELETE too: the product, its stock batches (all branches),
-- pack units, barcodes, branch/customer prices, price tiers,
-- default-discount scheme and BOM rows go permanently.
--
-- History must not break or change: old bills, GRNs, returns,
-- transfers, counts, adjustments, assemblies and opening entries
-- keep their rows and their money. So this migration turns every
-- HISTORY reference to products/stock_batches into ON DELETE
-- SET NULL and adds name/sku/cost snapshots to those rows:
--
--   * retail_sale_items already snapshots product_name + prices;
--     it gains product_sku + cost_paisa (per base unit) so bill
--     search and profit keep working after the product is gone.
--   * retail_sale_batches / retail_sale_return_batches gain
--     unit_cost_paisa so COGS (A-01 / C7 / Month Close) is exact
--     after the batches are deleted.
--   * GRN items, purchase-return lines, stock adjustments, count
--     lines, transfer items, purchase-order items, opening lines
--     and assembly rows gain product_name.
--
-- Snapshots are backfilled here for existing rows; the delete
-- transaction re-stamps the deleting product's rows before the
-- DELETE, so rows created after this migration are covered too.
--
-- Owned rows keep ON DELETE CASCADE (units, batches, barcodes,
-- branch/customer prices, tiers, BOM). Bakery production tables
-- keep RESTRICT — the delete route pre-checks them and refuses
-- with a clear message instead of failing on the FK.
-- ============================================================================

-- --- Snapshot columns -------------------------------------------------------
ALTER TABLE retail_sale_items
    ADD COLUMN IF NOT EXISTS product_sku text,
    ADD COLUMN IF NOT EXISTS cost_paisa bigint;
ALTER TABLE retail_sale_batches
    ADD COLUMN IF NOT EXISTS unit_cost_paisa bigint;
ALTER TABLE retail_sale_return_batches
    ADD COLUMN IF NOT EXISTS unit_cost_paisa bigint;
ALTER TABLE retail_grn_items
    ADD COLUMN IF NOT EXISTS product_name text;
ALTER TABLE retail_purchase_return_lines
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE retail_stock_adjustments
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE retail_stock_count_lines
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text,
    ADD COLUMN IF NOT EXISTS cost_paisa bigint;
ALTER TABLE stock_transfer_items
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE retail_purchase_order_items
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE retail_opening_stock_lines
    ADD COLUMN IF NOT EXISTS product_name text;
ALTER TABLE retail_assemblies
    ADD COLUMN IF NOT EXISTS product_name text,
    ADD COLUMN IF NOT EXISTS product_sku text;
ALTER TABLE retail_assembly_lines
    ADD COLUMN IF NOT EXISTS product_name text;
ALTER TABLE retail_assembly_allocations
    ADD COLUMN IF NOT EXISTS product_name text;

-- --- Backfill snapshots for existing history --------------------------------
UPDATE retail_sale_items i
   SET product_sku = p.sku, cost_paisa = p.cost_paisa
  FROM products p
 WHERE p.id = i.product_id
   AND (i.product_sku IS NULL OR i.cost_paisa IS NULL);
UPDATE retail_sale_batches sb
   SET unit_cost_paisa = b.cost_paisa
  FROM stock_batches b
 WHERE b.id = sb.batch_id AND sb.unit_cost_paisa IS NULL;
UPDATE retail_sale_return_batches rb
   SET unit_cost_paisa = b.cost_paisa
  FROM stock_batches b
 WHERE b.id = rb.batch_id AND rb.unit_cost_paisa IS NULL;
UPDATE retail_grn_items i SET product_name = p.name
  FROM products p WHERE p.id = i.product_id AND i.product_name IS NULL;
UPDATE retail_purchase_return_lines l
   SET product_name = p.name, product_sku = p.sku
  FROM products p WHERE p.id = l.product_id AND l.product_name IS NULL;
UPDATE retail_stock_adjustments a
   SET product_name = p.name, product_sku = p.sku
  FROM products p WHERE p.id = a.product_id AND a.product_name IS NULL;
UPDATE retail_stock_count_lines l
   SET product_name = p.name, product_sku = p.sku, cost_paisa = p.cost_paisa
  FROM products p WHERE p.id = l.product_id AND l.product_name IS NULL;
UPDATE stock_transfer_items i
   SET product_name = p.name, product_sku = p.sku
  FROM products p WHERE p.id = i.product_id AND i.product_name IS NULL;
UPDATE retail_purchase_order_items i
   SET product_name = p.name, product_sku = p.sku
  FROM products p WHERE p.id = i.product_id AND i.product_name IS NULL;
UPDATE retail_opening_stock_lines l SET product_name = p.name
  FROM products p WHERE p.id = l.product_id AND l.product_name IS NULL;
UPDATE retail_assemblies a
   SET product_name = p.name, product_sku = p.sku
  FROM products p WHERE p.id = a.product_id AND a.product_name IS NULL;
UPDATE retail_assembly_lines l SET product_name = p.name
  FROM products p WHERE p.id = l.component_product_id AND l.product_name IS NULL;
UPDATE retail_assembly_allocations a SET product_name = p.name
  FROM products p WHERE p.id = a.component_product_id AND a.product_name IS NULL;

-- --- History FKs: RESTRICT/CASCADE -> SET NULL, columns nullable ------------
ALTER TABLE retail_sale_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_sale_items DROP CONSTRAINT IF EXISTS retail_sale_items_product_id_fkey;
ALTER TABLE retail_sale_items ADD CONSTRAINT retail_sale_items_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_grn_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_grn_items DROP CONSTRAINT IF EXISTS retail_grn_items_product_id_fkey;
ALTER TABLE retail_grn_items ADD CONSTRAINT retail_grn_items_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_purchase_return_lines ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_purchase_return_lines DROP CONSTRAINT IF EXISTS retail_purchase_return_lines_product_id_fkey;
ALTER TABLE retail_purchase_return_lines ADD CONSTRAINT retail_purchase_return_lines_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_stock_adjustments ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_stock_adjustments DROP CONSTRAINT IF EXISTS retail_stock_adjustments_product_id_fkey;
ALTER TABLE retail_stock_adjustments ADD CONSTRAINT retail_stock_adjustments_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_stock_count_lines ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_stock_count_lines DROP CONSTRAINT IF EXISTS retail_stock_count_lines_product_id_fkey;
ALTER TABLE retail_stock_count_lines ADD CONSTRAINT retail_stock_count_lines_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE stock_transfer_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE stock_transfer_items DROP CONSTRAINT IF EXISTS stock_transfer_items_product_id_fkey;
ALTER TABLE stock_transfer_items ADD CONSTRAINT stock_transfer_items_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;
ALTER TABLE stock_transfer_items ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE stock_transfer_items DROP CONSTRAINT IF EXISTS stock_transfer_items_batch_id_fkey;
ALTER TABLE stock_transfer_items ADD CONSTRAINT stock_transfer_items_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE SET NULL;

ALTER TABLE retail_purchase_order_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_purchase_order_items DROP CONSTRAINT IF EXISTS retail_purchase_order_items_product_id_fkey;
ALTER TABLE retail_purchase_order_items ADD CONSTRAINT retail_purchase_order_items_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_opening_stock_lines ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_opening_stock_lines DROP CONSTRAINT IF EXISTS retail_opening_stock_lines_product_id_fkey;
ALTER TABLE retail_opening_stock_lines ADD CONSTRAINT retail_opening_stock_lines_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_assemblies ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE retail_assemblies DROP CONSTRAINT IF EXISTS retail_assemblies_product_id_fkey;
ALTER TABLE retail_assemblies ADD CONSTRAINT retail_assemblies_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_assembly_lines ALTER COLUMN component_product_id DROP NOT NULL;
ALTER TABLE retail_assembly_lines DROP CONSTRAINT IF EXISTS retail_assembly_lines_component_product_id_fkey;
ALTER TABLE retail_assembly_lines ADD CONSTRAINT retail_assembly_lines_component_product_id_fkey
    FOREIGN KEY (component_product_id) REFERENCES products (id) ON DELETE SET NULL;

ALTER TABLE retail_assembly_allocations ALTER COLUMN component_product_id DROP NOT NULL;
ALTER TABLE retail_assembly_allocations DROP CONSTRAINT IF EXISTS retail_assembly_allocations_component_product_id_fkey;
ALTER TABLE retail_assembly_allocations ADD CONSTRAINT retail_assembly_allocations_component_product_id_fkey
    FOREIGN KEY (component_product_id) REFERENCES products (id) ON DELETE SET NULL;
ALTER TABLE retail_assembly_allocations ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE retail_assembly_allocations DROP CONSTRAINT IF EXISTS retail_assembly_allocations_batch_id_fkey;
ALTER TABLE retail_assembly_allocations ADD CONSTRAINT retail_assembly_allocations_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE SET NULL;

ALTER TABLE retail_sale_batches ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE retail_sale_batches DROP CONSTRAINT IF EXISTS retail_sale_batches_batch_id_fkey;
ALTER TABLE retail_sale_batches ADD CONSTRAINT retail_sale_batches_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE SET NULL;

ALTER TABLE retail_sale_return_batches ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE retail_sale_return_batches DROP CONSTRAINT IF EXISTS retail_sale_return_batches_batch_id_fkey;
ALTER TABLE retail_sale_return_batches ADD CONSTRAINT retail_sale_return_batches_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE SET NULL;

ALTER TABLE stock_transfer_batches ALTER COLUMN batch_id DROP NOT NULL;
ALTER TABLE stock_transfer_batches DROP CONSTRAINT IF EXISTS stock_transfer_batches_batch_id_fkey;
ALTER TABLE stock_transfer_batches ADD CONSTRAINT stock_transfer_batches_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES stock_batches (id) ON DELETE SET NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (208, 'Permanent product delete (owner Dec 8): history references to products/stock_batches become ON DELETE SET NULL with product_name/sku/cost snapshots (sale items sku+cost, sale/return batch unit cost, GRN/return/adjustment/count/transfer/PO/opening/assembly names) so a product and its stock can be deleted permanently while old bills, GRNs and reports keep exact rows and totals; owned rows still cascade; bakery production FKs stay RESTRICT and the delete route refuses those with a clear message.')
ON CONFLICT (version) DO NOTHING;
