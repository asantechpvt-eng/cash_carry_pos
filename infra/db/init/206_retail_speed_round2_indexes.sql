-- ============================================================================
-- AsanTech POS — 206: Speed round 2 indexes (owner orders Dec 8, 2026:
-- "Speed mazeed bhtr kro" + "Hr ak ak tab foran khulni chaye" — every
-- tab must open instantly)
-- ============================================================================
-- At 46,817 products the products search matches nine fields with
-- ILIKE '%q%'; migration 196 trigram-indexed name/sku/barcode only, so
-- brand/category matches still forced a sequential scan of the whole
-- catalog. Ordered catalog/stock pages sort by name inside one tenant.
-- The counter/sale scheme slice matches retail_schemes by
-- config->>'category'. All additive; no data or behaviour change.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS idx_products_brand_trgm
    ON products USING gin (brand gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_category_trgm
    ON products USING gin (category gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_tenant_name
    ON products (tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_retail_schemes_category
    ON retail_schemes ((config->>'category'));

INSERT INTO _meta.schema_version (version, description)
VALUES (206, 'Speed round 2 (owner Dec 8): pg_trgm GIN on products(brand, category), btree products(tenant_id, name), expression index retail_schemes(config category) so every tab opens instantly at 46,817 products. No data or behaviour change.')
ON CONFLICT (version) DO NOTHING;
