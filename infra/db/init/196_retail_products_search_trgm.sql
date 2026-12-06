-- ============================================================================
-- AsanTech POS — 196: Trigram search indexes for the retail catalog
-- (owner order Dec 6, 2026: "ap speed optimization 1000 ya 2000
-- products k hisb sy kro na")
-- ============================================================================
-- GET /api/retail/products?q= matches name / SKU / barcode with
-- ILIKE '%q%' — a leading-wildcard substring search no btree can
-- serve, so every search was a sequential scan of the tenant's
-- products. At 54 products that is invisible; at 2000 it is the
-- search cost. pg_trgm GIN indexes serve exactly this predicate
-- (ILIKE '%...%') and change no data and no behaviour — the same
-- rows match, just without scanning the whole table.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_products_name_trgm
    ON products USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_sku_trgm
    ON products USING gin (sku gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_barcode_trgm
    ON products USING gin (barcode gin_trgm_ops);

INSERT INTO _meta.schema_version (version, description)
VALUES (196, 'Speed at 2000-product scale (owner Dec 6): pg_trgm GIN indexes on products(name, sku, barcode) so the catalog ILIKE substring search stays indexed as the catalog grows to thousands. No data or behaviour change.')
ON CONFLICT (version) DO NOTHING;
