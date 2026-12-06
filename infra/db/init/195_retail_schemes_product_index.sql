-- ============================================================================
-- AsanTech POS — 195: Speed index for per-product scheme lookups
-- (owner order Dec 6, 2026: "ham ny speed optimization b krni h")
-- ============================================================================
-- A product's Default Discount scheme is resolved by
-- config->>'productId' (fetchProductDefaultDiscountScheme and its
-- batched twin) on every product read and product save. Without an
-- index that is a sequential scan of retail_schemes per lookup.
-- The expression index below serves exactly that predicate; it
-- changes no data and no behaviour — lookups return the same rows,
-- just without scanning the whole table as schemes accumulate.
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_retail_schemes_config_product
    ON retail_schemes ((config->>'productId'));

INSERT INTO _meta.schema_version (version, description)
VALUES (195, 'Speed (owner Dec 6): expression index on retail_schemes (config->>productId) so per-product Default Discount scheme lookups stay indexed as schemes accumulate. No data or behaviour change.')
ON CONFLICT (version) DO NOTHING;
