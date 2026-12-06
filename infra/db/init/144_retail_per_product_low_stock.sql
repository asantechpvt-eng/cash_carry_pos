-- ============================================================================
-- AsanTech POS — 144: Retail per-product low-stock alert (Xona clone, Nov 2026)
-- ============================================================================
-- low_stock_alert — per-product low-stock alert level, in base units.
-- NULL means "use the tenant default"
-- (tenant_settings.retail_low_stock_threshold, migration 140, Xona
-- default 5). A product whose total on-hand quantity is at or below
-- its effective level counts as low stock (lib/retail-stock-store.ts
-- resolves per-product ?? tenant threshold; lib/retail-stock.ts
-- effectiveLowStockThreshold is the pure rule, covered by tests).
--
-- Why nullable (not DEFAULT 5): a tenant that later changes its shop
-- default must move every product that never set its own level; NULL
-- products follow the default automatically, and only products with
-- an explicit level stay pinned. Xona's Add Product form has this
-- field per product (default 5); ours keeps the same default through
-- the tenant setting and lets the form override it per product.
--
-- Numbering: 144, above the shared-line max (143). Each file inserts
-- its own _meta.schema_version row, as 070 did after 071 — gaps are
-- harmless.
-- ============================================================================

ALTER TABLE products
    ADD COLUMN IF NOT EXISTS low_stock_alert integer
        CHECK (low_stock_alert IS NULL OR (low_stock_alert >= 0 AND low_stock_alert <= 100000));

INSERT INTO _meta.schema_version (version, description)
VALUES (144, 'Retail per-product low-stock alert (Xona clone): products.low_stock_alert nullable, NULL follows tenant_settings.retail_low_stock_threshold')
ON CONFLICT (version) DO NOTHING;
