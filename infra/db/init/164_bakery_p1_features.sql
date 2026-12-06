-- ============================================================================
-- AsanTech POS — 164: Bakery P1 features (bake plan, cake matrix,
-- leftover write-off, delivery sheet, recipe scaling + true cost)
-- ============================================================================
-- Owner order Nov 10 2026 ~04:22 PKT: build the P1 five from the bakery
-- features research (HAVE 27 / PARTIAL 16 / MISSING 17) — fully customized
-- and advanced. Research: hidden_files/bakery-department-store/
-- bakery-features-research-nov10.md. Build notes:
-- hidden_files/bakery-department-store/bakery-p1-features/
-- build-notes-nov10.md.
--
--   1. Bake plan (A8): bakery_bake_plans + bakery_bake_plan_lines —
--      one plan per day per tenant; a draft can be re-planned, an
--      applied plan is read-only history. Suggested qty = one day's
--      cover (avg daily sold over the lookback − finished stock on
--      hand), computed in the API, stored on the lines.
--   2. Cake Matrix (B3/B4): bakery_cake_sizes (weight kg, servings,
--      base price) + bakery_cake_options (tier|filling|decoration,
--      flat or per-kg price) + bakery_pickup_slots (label, times,
--      max orders per day). The order stores its matrix choices +
--      computed price in bakery_advance_orders.cake_config (jsonb);
--      daily limit + slot capacity are enforced in the API.
--   3. Leftover write-off (A16): bakery_leftover_writeoffs + a new
--      adjustment reason 'leftover_spoilage' (same guarded DO-block
--      pattern as 159). The write-off deducts the batch through the
--      existing adjustment ledger — the bake plan reads on-hand stock,
--      so a write-off lowers tomorrow's suggestion.
--   4. Delivery sheet (B9): bakery_riders (own riders) +
--      bakery_deliveries (one per advance order; rider, address,
--      status, cash to collect / collected). Delivery never posts
--      money itself — "Deliver now" runs the existing delivery sale.
--   5. Recipe scaling + true cost (A10/A14): bakery_recipes gains
--      labour_minutes + packaging_cost_paisa; the rate + overhead %
--      live in tenant_settings (see below).
--
-- Settings (tenant_settings, fixed-column pattern): every P1 feature
-- is switchable + tuned per tenant — nothing hard-coded:
--   bakery_bake_plan_enabled (true), bakery_bake_plan_lookback_days
--     (7, 1–30), bakery_cake_matrix_enabled (true),
--     bakery_cake_pricing_basis (per_kg|per_serving, default per_kg),
--     bakery_daily_cake_limit (5, 0 = no limit),
--     bakery_delivery_enabled (true),
--     bakery_labour_rate_paisa_per_hour (0),
--     bakery_overhead_percent (0, 0–100),
--     bakery_leftover_enabled (true).
-- Defaults applied for the report's open decisions: cake pricing
-- supports BOTH per-kg and per-serving (the setting picks the quote
-- unit); markdown stays manual-only (auto-markdown is P2, no setting
-- shipped); no online ordering; delivery uses own riders.
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; quantities numeric(14,3); money integer paisa.
-- Every statement is re-runnable (IF NOT EXISTS / ON CONFLICT DO
-- NOTHING / guarded DO blocks).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- P1 settings columns
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS bakery_bake_plan_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS bakery_bake_plan_lookback_days integer NOT NULL DEFAULT 7
        CHECK (bakery_bake_plan_lookback_days >= 1 AND bakery_bake_plan_lookback_days <= 30),
    ADD COLUMN IF NOT EXISTS bakery_cake_matrix_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS bakery_cake_pricing_basis text NOT NULL DEFAULT 'per_kg'
        CHECK (bakery_cake_pricing_basis IN ('per_kg', 'per_serving')),
    ADD COLUMN IF NOT EXISTS bakery_daily_cake_limit integer NOT NULL DEFAULT 5
        CHECK (bakery_daily_cake_limit >= 0),
    ADD COLUMN IF NOT EXISTS bakery_delivery_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS bakery_labour_rate_paisa_per_hour bigint NOT NULL DEFAULT 0
        CHECK (bakery_labour_rate_paisa_per_hour >= 0),
    ADD COLUMN IF NOT EXISTS bakery_overhead_percent numeric(5,2) NOT NULL DEFAULT 0
        CHECK (bakery_overhead_percent >= 0 AND bakery_overhead_percent <= 100),
    ADD COLUMN IF NOT EXISTS bakery_leftover_enabled boolean NOT NULL DEFAULT true;

-- ----------------------------------------------------------------------------
-- Recipe true-cost fields (A14): labour minutes + packaging per yield
-- ----------------------------------------------------------------------------
ALTER TABLE bakery_recipes
    ADD COLUMN IF NOT EXISTS labour_minutes numeric(14,3) NOT NULL DEFAULT 0
        CHECK (labour_minutes >= 0),
    ADD COLUMN IF NOT EXISTS packaging_cost_paisa bigint NOT NULL DEFAULT 0
        CHECK (packaging_cost_paisa >= 0);

-- ----------------------------------------------------------------------------
-- Advance orders gain delivery mode, pickup slot + cake config (B3/B4/B9)
-- ----------------------------------------------------------------------------
ALTER TABLE bakery_advance_orders
    ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'pickup'
        CHECK (delivery_mode IN ('pickup', 'delivery')),
    ADD COLUMN IF NOT EXISTS delivery_address text,
    ADD COLUMN IF NOT EXISTS pickup_slot_id uuid,
    ADD COLUMN IF NOT EXISTS cake_config jsonb,
    ADD COLUMN IF NOT EXISTS is_custom_cake boolean NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- Bake plans (A8)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_bake_plans (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    plan_date   date        NOT NULL,
    status      text        NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'applied', 'cancelled')),
    created_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, plan_date)
);
CREATE INDEX IF NOT EXISTS idx_bakery_bake_plans_tenant_date
    ON bakery_bake_plans (tenant_id, plan_date DESC);

ALTER TABLE bakery_bake_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_bake_plans_tenant_isolation ON bakery_bake_plans;
CREATE POLICY bakery_bake_plans_tenant_isolation ON bakery_bake_plans
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_bake_plans TO pos_app;

CREATE TABLE IF NOT EXISTS bakery_bake_plan_lines (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    plan_id             uuid        NOT NULL REFERENCES bakery_bake_plans (id) ON DELETE CASCADE,
    recipe_id           uuid        NOT NULL REFERENCES bakery_recipes (id) ON DELETE RESTRICT,
    finished_product_id uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    suggested_qty       numeric(14,3) NOT NULL CHECK (suggested_qty >= 0),
    planned_qty         numeric(14,3) NOT NULL CHECK (planned_qty >= 0),
    avg_daily_qty       numeric(14,3) NOT NULL CHECK (avg_daily_qty >= 0),
    on_hand_qty         numeric(14,3) NOT NULL CHECK (on_hand_qty >= 0),
    raw_short           boolean     NOT NULL DEFAULT false,
    raw_short_note      text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (plan_id, recipe_id)
);
CREATE INDEX IF NOT EXISTS idx_bakery_bake_plan_lines_plan
    ON bakery_bake_plan_lines (tenant_id, plan_id);

ALTER TABLE bakery_bake_plan_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_bake_plan_lines_tenant_isolation ON bakery_bake_plan_lines;
CREATE POLICY bakery_bake_plan_lines_tenant_isolation ON bakery_bake_plan_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_bake_plan_lines TO pos_app;

-- ----------------------------------------------------------------------------
-- Cake Matrix (B3): sizes + options
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_cake_sizes (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name             text        NOT NULL,
    weight_kg        numeric(14,3) NOT NULL CHECK (weight_kg > 0),
    servings         integer     NOT NULL CHECK (servings > 0),
    base_price_paisa bigint      NOT NULL CHECK (base_price_paisa >= 0),
    is_active        boolean     NOT NULL DEFAULT true,
    sort_order       integer     NOT NULL DEFAULT 0,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_cake_sizes_tenant
    ON bakery_cake_sizes (tenant_id, sort_order, created_at);

ALTER TABLE bakery_cake_sizes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_cake_sizes_tenant_isolation ON bakery_cake_sizes;
CREATE POLICY bakery_cake_sizes_tenant_isolation ON bakery_cake_sizes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_cake_sizes TO pos_app;

CREATE TABLE IF NOT EXISTS bakery_cake_options (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    kind             text        NOT NULL CHECK (kind IN ('tier', 'filling', 'decoration')),
    name             text        NOT NULL,
    price_paisa      bigint      NOT NULL CHECK (price_paisa >= 0),
    price_mode       text        NOT NULL DEFAULT 'flat'
        CHECK (price_mode IN ('flat', 'per_kg')),
    is_active        boolean     NOT NULL DEFAULT true,
    sort_order       integer     NOT NULL DEFAULT 0,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_cake_options_tenant_kind
    ON bakery_cake_options (tenant_id, kind, sort_order, created_at);

ALTER TABLE bakery_cake_options ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_cake_options_tenant_isolation ON bakery_cake_options;
CREATE POLICY bakery_cake_options_tenant_isolation ON bakery_cake_options
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_cake_options TO pos_app;

-- ----------------------------------------------------------------------------
-- Pickup slots (B4): label + time window + max custom cakes per day
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_pickup_slots (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    label            text        NOT NULL,
    start_time       time        NOT NULL,
    end_time         time        NOT NULL,
    max_orders       integer     NOT NULL DEFAULT 5 CHECK (max_orders > 0),
    is_active        boolean     NOT NULL DEFAULT true,
    sort_order       integer     NOT NULL DEFAULT 0,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    CHECK (end_time > start_time)
);
CREATE INDEX IF NOT EXISTS idx_bakery_pickup_slots_tenant
    ON bakery_pickup_slots (tenant_id, sort_order, created_at);

ALTER TABLE bakery_pickup_slots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_pickup_slots_tenant_isolation ON bakery_pickup_slots;
CREATE POLICY bakery_pickup_slots_tenant_isolation ON bakery_pickup_slots
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_pickup_slots TO pos_app;

-- The pickup-slot FK lives AFTER the bakery_pickup_slots table is
-- created (it referenced the table before it existed — staging
-- deploy 10 Nov 2026 failed on it). The column is NULL everywhere
-- at first, so the FK is safe to add now (no rows reference a slot).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'bakery_advance_orders'::regclass
           AND conname = 'bakery_advance_orders_pickup_slot_fk'
    ) THEN
        ALTER TABLE bakery_advance_orders
            ADD CONSTRAINT bakery_advance_orders_pickup_slot_fk
            FOREIGN KEY (pickup_slot_id) REFERENCES bakery_pickup_slots (id)
            ON DELETE SET NULL;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- Riders (B9): the bakery's own delivery riders
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_riders (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    phone      text,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_riders_tenant
    ON bakery_riders (tenant_id, is_active, created_at);

ALTER TABLE bakery_riders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_riders_tenant_isolation ON bakery_riders;
CREATE POLICY bakery_riders_tenant_isolation ON bakery_riders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_riders TO pos_app;

-- ----------------------------------------------------------------------------
-- Deliveries (B9): one row per advance order, never a money posting
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_deliveries (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    advance_order_id     uuid        NOT NULL REFERENCES bakery_advance_orders (id) ON DELETE CASCADE,
    rider_id             uuid        REFERENCES bakery_riders (id) ON DELETE SET NULL,
    address              text,
    status               text        NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'out_for_delivery', 'delivered', 'failed')),
    cash_to_collect_paisa bigint     NOT NULL DEFAULT 0 CHECK (cash_to_collect_paisa >= 0),
    cash_collected_paisa bigint      NOT NULL DEFAULT 0 CHECK (cash_collected_paisa >= 0),
    notes                text,
    delivered_at         timestamptz,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, advance_order_id)
);
CREATE INDEX IF NOT EXISTS idx_bakery_deliveries_tenant_status
    ON bakery_deliveries (tenant_id, status, created_at DESC);

ALTER TABLE bakery_deliveries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_deliveries_tenant_isolation ON bakery_deliveries;
CREATE POLICY bakery_deliveries_tenant_isolation ON bakery_deliveries
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_deliveries TO pos_app;

-- ----------------------------------------------------------------------------
-- Leftover write-offs (A16): the closing screen's record
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_leftover_writeoffs (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    writeoff_date date       NOT NULL,
    product_id   uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    batch_id     uuid        REFERENCES stock_batches (id) ON DELETE SET NULL,
    qty          numeric(14,3) NOT NULL CHECK (qty > 0),
    reason       text        NOT NULL,
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_leftover_writeoffs_tenant_date
    ON bakery_leftover_writeoffs (tenant_id, writeoff_date DESC, created_at DESC);

ALTER TABLE bakery_leftover_writeoffs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_leftover_writeoffs_tenant_isolation ON bakery_leftover_writeoffs;
CREATE POLICY bakery_leftover_writeoffs_tenant_isolation ON bakery_leftover_writeoffs
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_leftover_writeoffs TO pos_app;

-- ----------------------------------------------------------------------------
-- The adjustment ledger gains the leftover-spoilage reason (same
-- guarded DO-block pattern as 159): widen the CHECK only if it does
-- not yet mention leftover_spoilage, so a re-run is a no-op.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    v_conname text;
BEGIN
    SELECT conname INTO v_conname
      FROM pg_constraint
     WHERE conrelid = 'retail_stock_adjustments'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%reason_code%'
       AND pg_get_constraintdef(oid) NOT LIKE '%leftover_spoilage%'
     LIMIT 1;
    IF v_conname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE retail_stock_adjustments DROP CONSTRAINT %I', v_conname);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'retail_stock_adjustments'::regclass
           AND conname = 'retail_stock_adjustments_reason_code_check'
    ) THEN
        ALTER TABLE retail_stock_adjustments
            ADD CONSTRAINT retail_stock_adjustments_reason_code_check
            CHECK (reason_code IN ('damage', 'expiry', 'theft', 'correction', 'count_variance', 'other', 'production_wastage', 'leftover_spoilage'));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (164, 'Bakery P1 features (research P1 five): tenant_settings gains bake-plan / cake-matrix / delivery / labour-rate / overhead / leftover settings; bakery_recipes gains labour_minutes + packaging_cost_paisa; bakery_advance_orders gains delivery_mode, delivery_address, pickup_slot_id, cake_config, is_custom_cake; new tables bakery_bake_plans + bakery_bake_plan_lines, bakery_cake_sizes, bakery_cake_options, bakery_pickup_slots, bakery_riders, bakery_deliveries, bakery_leftover_writeoffs; adjustment reason leftover_spoilage; RLS tenant-isolation + pos_app grants on all new tables')
ON CONFLICT (version) DO NOTHING;
