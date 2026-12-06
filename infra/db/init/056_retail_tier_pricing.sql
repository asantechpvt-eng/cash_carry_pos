-- ============================================================================
-- AsanTech POS — 056: Retail quantity-break (tier) pricing (Wave 1, b3)
-- ============================================================================
-- Per-product price tiers: when a counter bill line's quantity reaches
-- a tier's min_qty, the line unit price becomes the tier price (the
-- highest min_qty <= qty wins). A tier may be product-wide
-- (unit_id NULL) or specific to one sellable unit (product_units).
-- wholesale_price_paisa is nullable: NULL means "fall back to the
-- product/unit wholesale logic" (lib/retail-sale resolveUnitPricePaisa).
--
-- Setting: tenant_settings.retail_tier_pricing_enabled (default true).
-- The feature is inert for products with no tiers, so the default
-- preserves current behaviour exactly.
-- ============================================================================

CREATE TABLE retail_price_tiers (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id            uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    unit_id               uuid        REFERENCES product_units (id) ON DELETE CASCADE,
    min_qty               numeric(14,3) NOT NULL CHECK (min_qty > 0),
    retail_price_paisa    bigint      NOT NULL CHECK (retail_price_paisa >= 0),
    wholesale_price_paisa bigint      CHECK (wholesale_price_paisa >= 0),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_price_tiers_tenant ON retail_price_tiers (tenant_id);
CREATE INDEX idx_retail_price_tiers_product ON retail_price_tiers (tenant_id, product_id, min_qty);
CREATE UNIQUE INDEX uq_retail_price_tiers_product_unit_qty
    ON retail_price_tiers (tenant_id, product_id, COALESCE(unit_id, '00000000-0000-0000-0000-000000000000'::uuid), min_qty);

ALTER TABLE retail_price_tiers ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_price_tiers_tenant_isolation ON retail_price_tiers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_tier_pricing_enabled boolean NOT NULL DEFAULT true;

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_price_tiers TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (56, 'Retail tier pricing (Wave 1 b3): retail_price_tiers (product, optional unit, min_qty, retail paisa, nullable wholesale paisa) + tenant_settings.retail_tier_pricing_enabled default true (inert without tiers)')
ON CONFLICT (version) DO NOTHING;
