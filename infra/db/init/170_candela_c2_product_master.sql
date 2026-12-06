-- ============================================================================
-- AsanTech POS — 170: Candela C2 product master depth (Nov 2026)
-- ============================================================================
-- Builds on 001–169. The product master grows the structured
-- attributes Candela's Product Definition carries (audit Nov 19,
-- batch C2 rows #1, #7–#21, #24–#28, #32, #35–#42). Every new
-- column is nullable or defaulted, so every existing product keeps
-- exactly today's behaviour:
--
--   Hierarchy (REAL tables, not a rename of the flat text field):
--     retail_line_items      — top grouping, e.g. GROCERY (#1)
--     retail_subcategories   — under a line item (#10)
--     retail_product_groups  — under a sub-category (#11)
--     products carries the three FKs (NULL = ungrouped). The flat
--     `category` text column stays as-is (Candela #9) — the
--     hierarchy sits above it, it does not replace it.
--   Supplier (#18): products.supplier_id -> suppliers (default
--     supplier tied to the product master; GRN keeps its own
--     supplier until C4 reads this one).
--   Tax (#24–#27): tax_code text; purchase_tax_percent +
--     purchase_tax_basis ('retail' | 'purchase') — purchase-side
--     tax, applied by GRN in C4, stored here; sales_tax_mode
--     ('inherit' | 'percent' | 'value' | 'exempt') with
--     sales_tax_percent / sales_tax_value_paisa — 'inherit' (the
--     default) keeps the tenant-level GST rate exactly as today.
--   Inventory (#35–#36): optimal_stock / maximum_stock (minimum
--     already exists as low_stock_alert, 144).
--   Notes (#7–#8): technical_detail / internal_comments.
--   Price date (#32): price_effective_date — records when the
--     current price took effect; no scheduling behaviour in C2.
--   Product type (#33): product_type 'basic' | 'assembly' — the
--     FLAG only. The BOM itself is C3; an assembly product with
--     no components behaves exactly like a basic one until then.
--   Attributes (#12–#17, #19–#21): age_group, packaging_type,
--     cal_season, product_gender, quality, life_type,
--     acquire_type, purchase_type, additional_attribute — plain
--     text classifications, all optional.
--   Flags (#37–#42): not_for_discount (default false),
--     allow_price_change (default true = today's behaviour),
--     allow_below_cost_sale (default true = today's behaviour),
--     no_barcode_print (default false), floating_price (default
--     false), user_price (default true = per-customer prices keep
--     applying exactly as today; switching it off excludes the
--     product from customer-price overrides).
--
-- Average cost (#28) is NOT a stored column: it is computed from
-- stock_batches (qty-weighted cost) in the product detail query —
-- a stored figure would go stale on every receipt.
--
-- Currency (#45): PKR-only by design — no column, no table.
-- Web Item (#43): skipped by owner decision — no column.
--
-- No RLS change (products already tenant-isolated since 036; the
-- three new tables get the same hardened policy shape). No
-- backfill: NULLs mean "not set".
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Hierarchy tables.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_line_items (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text NOT NULL,
    is_active   boolean NOT NULL DEFAULT true,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX IF NOT EXISTS idx_retail_line_items_tenant
    ON retail_line_items (tenant_id, is_active, name);
ALTER TABLE retail_line_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_line_items_tenant_isolation ON retail_line_items;
CREATE POLICY retail_line_items_tenant_isolation ON retail_line_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_subcategories (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    line_item_id  uuid REFERENCES retail_line_items (id) ON DELETE SET NULL,
    name          text NOT NULL,
    is_active     boolean NOT NULL DEFAULT true,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX IF NOT EXISTS idx_retail_subcategories_tenant
    ON retail_subcategories (tenant_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_retail_subcategories_line_item
    ON retail_subcategories (line_item_id);
ALTER TABLE retail_subcategories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_subcategories_tenant_isolation ON retail_subcategories;
CREATE POLICY retail_subcategories_tenant_isolation ON retail_subcategories
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS retail_product_groups (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    subcategory_id  uuid REFERENCES retail_subcategories (id) ON DELETE SET NULL,
    name            text NOT NULL,
    is_active       boolean NOT NULL DEFAULT true,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX IF NOT EXISTS idx_retail_product_groups_tenant
    ON retail_product_groups (tenant_id, is_active, name);
CREATE INDEX IF NOT EXISTS idx_retail_product_groups_subcategory
    ON retail_product_groups (subcategory_id);
ALTER TABLE retail_product_groups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_product_groups_tenant_isolation ON retail_product_groups;
CREATE POLICY retail_product_groups_tenant_isolation ON retail_product_groups
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_line_items, retail_subcategories, retail_product_groups
TO pos_app;

-- ----------------------------------------------------------------------------
-- Products — the new C2 columns.
-- ----------------------------------------------------------------------------
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS line_item_id uuid
        REFERENCES retail_line_items (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS subcategory_id uuid
        REFERENCES retail_subcategories (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS product_group_id uuid
        REFERENCES retail_product_groups (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS supplier_id uuid
        REFERENCES suppliers (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS tax_code text,
    ADD COLUMN IF NOT EXISTS purchase_tax_percent numeric(6,3)
        CHECK (purchase_tax_percent IS NULL OR (purchase_tax_percent >= 0 AND purchase_tax_percent <= 100)),
    ADD COLUMN IF NOT EXISTS purchase_tax_basis text
        CHECK (purchase_tax_basis IS NULL OR purchase_tax_basis IN ('retail', 'purchase')),
    ADD COLUMN IF NOT EXISTS sales_tax_mode text NOT NULL DEFAULT 'inherit'
        CHECK (sales_tax_mode IN ('inherit', 'percent', 'value', 'exempt')),
    ADD COLUMN IF NOT EXISTS sales_tax_percent numeric(6,3)
        CHECK (sales_tax_percent IS NULL OR (sales_tax_percent >= 0 AND sales_tax_percent <= 100)),
    ADD COLUMN IF NOT EXISTS sales_tax_value_paisa bigint
        CHECK (sales_tax_value_paisa IS NULL OR sales_tax_value_paisa >= 0),
    ADD COLUMN IF NOT EXISTS optimal_stock integer
        CHECK (optimal_stock IS NULL OR (optimal_stock >= 0 AND optimal_stock <= 1000000)),
    ADD COLUMN IF NOT EXISTS maximum_stock integer
        CHECK (maximum_stock IS NULL OR (maximum_stock >= 0 AND maximum_stock <= 1000000)),
    ADD COLUMN IF NOT EXISTS technical_detail text,
    ADD COLUMN IF NOT EXISTS internal_comments text,
    ADD COLUMN IF NOT EXISTS price_effective_date date,
    ADD COLUMN IF NOT EXISTS product_type text NOT NULL DEFAULT 'basic'
        CHECK (product_type IN ('basic', 'assembly')),
    ADD COLUMN IF NOT EXISTS age_group text,
    ADD COLUMN IF NOT EXISTS packaging_type text,
    ADD COLUMN IF NOT EXISTS cal_season text,
    ADD COLUMN IF NOT EXISTS product_gender text,
    ADD COLUMN IF NOT EXISTS quality text,
    ADD COLUMN IF NOT EXISTS life_type text,
    ADD COLUMN IF NOT EXISTS acquire_type text,
    ADD COLUMN IF NOT EXISTS purchase_type text,
    ADD COLUMN IF NOT EXISTS additional_attribute text,
    ADD COLUMN IF NOT EXISTS not_for_discount boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS allow_price_change boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS allow_below_cost_sale boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS no_barcode_print boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS floating_price boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS user_price boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_products_line_item ON products (tenant_id, line_item_id);
CREATE INDEX IF NOT EXISTS idx_products_subcategory ON products (tenant_id, subcategory_id);
CREATE INDEX IF NOT EXISTS idx_products_product_group ON products (tenant_id, product_group_id);
CREATE INDEX IF NOT EXISTS idx_products_supplier ON products (tenant_id, supplier_id);

INSERT INTO _meta.schema_version (version, description)
VALUES (170, 'Candela C2 product master depth: retail_line_items / retail_subcategories / retail_product_groups hierarchy tables (RLS tenant-isolated) + products FKs (line_item_id, subcategory_id, product_group_id, supplier_id) + tax_code, purchase_tax_percent/basis, sales_tax_mode/percent/value_paisa, optimal/maximum stock, technical_detail, internal_comments, price_effective_date, product_type basic/assembly (flag only, BOM is C3), attributes (age_group, packaging_type, cal_season, product_gender, quality, life_type, acquire_type, purchase_type, additional_attribute), flags (not_for_discount, allow_price_change, allow_below_cost_sale, no_barcode_print, floating_price, user_price) — all nullable/defaulted, existing rows keep today''s behaviour')
ON CONFLICT (version) DO NOTHING;
