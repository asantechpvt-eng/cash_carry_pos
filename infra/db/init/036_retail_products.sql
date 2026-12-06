-- ============================================================================
-- AsanTech POS — 036: Retail product catalog (Retail POS C1, step 2)
-- ============================================================================
-- Builds on 001–035. The retail pack's catalog foundation — data only,
-- no retail screens yet. Three NEW tenant-owned tables; the restaurant
-- tables (menu_items and everything else) are not touched:
--
--   products       — the retail catalog, separate from menu_items so a
--                    restaurant's menu and a shop's products can never
--                    blend. Every product carries a per-tenant unique
--                    SKU plus an optional barcode, cost / retail /
--                    wholesale prices, and a base unit (the unit stock
--                    is counted in — "piece" by default).
--   product_units  — sellable units above the base unit (carton, pack,
--                    piece, ...). factor_to_base says how many base
--                    units one of this unit contains (12 for a carton
--                    of 12 pieces); a unit may carry its own barcode
--                    and optional price overrides (NULL = inherit the
--                    product's prices).
--   stock_batches  — stock received in batches with an expiry date, so
--                    the counter can sell first-expiry-first-out (FEFO)
--                    in a later step. qty_on_hand is numeric: weighted
--                    goods (kg) are counted fractionally.
--
-- Standing rules honoured (same as 001–035):
--   * Every table carries tenant_id + RLS with the hardened policy
--     shape from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--     (unset context => NULL => zero rows, never an error, never a leak).
--   * All money is integer paisa (bigint here — a chain's catalogue
--     prices and costs outgrow int4 headroom sooner than a menu's).
--   * Access to these tables additionally requires the tenant to be a
--     retail business type: that gate is enforced in the app layer
--     (035 — lib/business-type.ts / requireFeature), ahead of RLS.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Products — the retail catalog.
-- ----------------------------------------------------------------------------
CREATE TABLE products (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    sku                   text        NOT NULL,
    barcode               text,
    name                  text        NOT NULL,
    brand                 text,
    category              text,
    cost_paisa            bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    retail_price_paisa    bigint      NOT NULL CHECK (retail_price_paisa >= 0),
    wholesale_price_paisa bigint      NOT NULL CHECK (wholesale_price_paisa >= 0),
    base_unit             text        NOT NULL DEFAULT 'piece',
    photo_url             text,
    is_active             boolean     NOT NULL DEFAULT true,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, sku)
);
CREATE INDEX idx_products_tenant ON products (tenant_id);
CREATE INDEX idx_products_tenant_category ON products (tenant_id, category);
CREATE UNIQUE INDEX uq_products_tenant_barcode
    ON products (tenant_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX idx_products_tenant_name
    ON products (tenant_id, (lower(name)));

ALTER TABLE products ENABLE ROW LEVEL SECURITY;
CREATE POLICY products_tenant_isolation ON products
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Product units — carton / pack / piece above the base unit.
-- ----------------------------------------------------------------------------
CREATE TABLE product_units (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id            uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    unit_name             text        NOT NULL,
    factor_to_base        numeric(14,4) NOT NULL CHECK (factor_to_base > 0),
    barcode               text,
    retail_price_paisa    bigint      CHECK (retail_price_paisa >= 0),
    wholesale_price_paisa bigint      CHECK (wholesale_price_paisa >= 0),
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, product_id, unit_name)
);
CREATE INDEX idx_product_units_tenant ON product_units (tenant_id);
CREATE INDEX idx_product_units_product ON product_units (product_id);
CREATE UNIQUE INDEX uq_product_units_tenant_barcode
    ON product_units (tenant_id, barcode) WHERE barcode IS NOT NULL;

ALTER TABLE product_units ENABLE ROW LEVEL SECURITY;
CREATE POLICY product_units_tenant_isolation ON product_units
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Stock batches — batch / expiry stock for FEFO selling (later step).
-- ----------------------------------------------------------------------------
CREATE TABLE stock_batches (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id  uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    batch_no    text        NOT NULL,
    expiry_date date,
    qty_on_hand numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
    cost_paisa  bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    received_at timestamptz NOT NULL DEFAULT now(),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_batches_tenant ON stock_batches (tenant_id);
CREATE INDEX idx_stock_batches_product ON stock_batches (product_id);
-- FEFO read pattern: a product's batches in expiry order (no-expiry last).
CREATE INDEX idx_stock_batches_fefo
    ON stock_batches (tenant_id, product_id, expiry_date NULLS LAST, received_at);

ALTER TABLE stock_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_batches_tenant_isolation ON stock_batches
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on the new tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  products, product_units, stock_batches
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (36, 'Retail product catalog (Retail POS C1 step 2): products (per-tenant unique SKU, nullable-unique barcode, cost/retail/wholesale integer paisa, base unit), product_units (factor to base, own barcode, price overrides), stock_batches (batch/expiry, FEFO index) — all RLS tenant-isolated; restaurant tables untouched')
ON CONFLICT (version) DO NOTHING;
