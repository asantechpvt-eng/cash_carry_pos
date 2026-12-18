-- ============================================================================
-- AsanTech POS — 250: Counter search / scheme-slice indexes
-- (speed slice Dec 18, 2026)
-- ============================================================================
-- The counter q slice matches a substring across the product's own
-- barcode AND its pack-unit barcodes (product_units) AND its
-- alternate barcodes (product_barcodes) with ILIKE '%q%'. Migration
-- 196 trigram-indexed products(name, sku, barcode) only, so the two
-- barcode subqueries still sequential-scanned their tables on every
-- keystroke search. pg_trgm GIN indexes serve exactly this
-- predicate (ILIKE '%...%').
--
-- The counter scheme slice (fetchActiveSchemesForSlice) also reads
-- the standing schemes that name no product and no category
-- (bill-level / bundle schemes) for the tenant, ordered by name,
-- on every slice load. The partial index below covers exactly
-- that branch: active, no productId, no category, by
-- (tenant_id, name) — the ~27k per-product default-discount
-- schemes stay out of it.
--
-- All additive; no data or behaviour change — the same rows match,
-- just without scanning the whole table.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_product_units_barcode_trgm
    ON product_units USING gin (barcode gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_product_barcodes_barcode_trgm
    ON product_barcodes USING gin (barcode gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_retail_schemes_standing_tenant_name
    ON retail_schemes (tenant_id, name)
    WHERE is_active
      AND config->>'productId' IS NULL
      AND config->>'category' IS NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (250, 'Speed Dec 18: pg_trgm GIN on product_units(barcode) + product_barcodes(barcode) for the counter substring search, partial index retail_schemes(tenant_id, name) WHERE is_active AND no productId/category for the scheme slice standing branch. No data or behaviour change.')
ON CONFLICT (version) DO NOTHING;
