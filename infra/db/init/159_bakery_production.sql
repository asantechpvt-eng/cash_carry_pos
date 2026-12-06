-- ============================================================================
-- AsanTech POS — 159: Bakery production orders (Bakery + Department
-- Store pack, Phase B/D4, Step 2)
-- ============================================================================
-- Spec §4.3 / §5 (spec migration 150 — D1 shift spec 150 → file 149;
-- Nov 9 merge renumber 149 → 159). The karkhana production flow, one
-- transaction per step, same discipline as retail sales:
--
--   bakery_production_orders — order_no UNIQUE per tenant ('PRD-1',
--     … — the GRN-038 numbering pattern: tenant-row lock, assigned
--     in the creating transaction). status
--     draft → in_progress → completed | cancelled. planned_qty,
--     planned_date, produced_by (karigar), started_at, completed_at,
--     actual_yield_qty, wastage_qty + wastage_reason. Completed
--     orders are never edited — a correction is a new adjustment
--     with a reason (same rule as Owner Khata).
--   bakery_production_order_items — snapshot of the recipe lines at
--     START (157/158): the recipe may change later; the order must
--     not. Includes the ingredient name as it stood, so the order
--     stays readable even if the product is renamed.
--   bakery_production_consumption — the FEFO dispatch record:
--     which source stock_batches each ingredient qty actually came
--     out of (mirroring retail_sale_batches / stock_transfer_batches),
--     with the cost_paisa snapshot per batch slice. One line may
--     split across batches. Optional lines are recorded here too
--     with batch_id NULL (costed, never deducted) — see the D4
--     build notes for the COGS account.
--
-- Completion creates the finished stock_batches at the Karkhana
-- location: qty_on_hand = actual_yield, expiry_date = production
-- date + finished_product.shelf_life_days (NULL shelf life = no
-- auto-expiry), cost_paisa = actual raw cost per unit — so the
-- later sale's COGS is exact. The finished goods then move to the
-- shop via the EXISTING stock_transfers flow (no new transfer
-- table; no auto-transfer on completion — the
-- bakery_auto_transfer_on_complete flag comes in D5's settings
-- migration and defaults false).
--
-- Wastage: wastage_qty is finished units lost in production (same
-- unit as actual_yield_qty). The finished batch is created at
-- actual + wastage and the wastage is then written out through the
-- existing retail_stock_adjustments ledger (reason_code
-- 'production_wastage'), so the batch on hand is exactly the
-- actual yield and the ledger shows the loss.
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; quantities numeric(14,3); money integer paisa.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Production orders
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_production_orders (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    order_no          text        NOT NULL,
    recipe_id         uuid        NOT NULL REFERENCES bakery_recipes (id) ON DELETE RESTRICT,
    planned_qty       numeric(14,3) NOT NULL CHECK (planned_qty > 0),
    status            text        NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'in_progress', 'completed', 'cancelled')),
    planned_date      date,
    produced_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    started_at        timestamptz,
    completed_at      timestamptz,
    actual_yield_qty  numeric(14,3) CHECK (actual_yield_qty IS NULL OR actual_yield_qty > 0),
    wastage_qty       numeric(14,3) NOT NULL DEFAULT 0 CHECK (wastage_qty >= 0),
    wastage_reason    text,
    approved_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, order_no)
);
CREATE INDEX IF NOT EXISTS idx_bakery_production_orders_tenant_status
    ON bakery_production_orders (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bakery_production_orders_recipe
    ON bakery_production_orders (tenant_id, recipe_id);

ALTER TABLE bakery_production_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_production_orders_tenant_isolation ON bakery_production_orders;
CREATE POLICY bakery_production_orders_tenant_isolation ON bakery_production_orders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_production_orders TO pos_app;

-- ----------------------------------------------------------------------------
-- Snapshot of the recipe lines at START
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_production_order_items (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    production_order_id   uuid        NOT NULL REFERENCES bakery_production_orders (id) ON DELETE CASCADE,
    ingredient_product_id uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    ingredient_name       text        NOT NULL,
    qty_per_yield         numeric(14,3) NOT NULL CHECK (qty_per_yield > 0),
    unit                  text        NOT NULL DEFAULT '',
    is_optional           boolean     NOT NULL DEFAULT false,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_production_order_items_order
    ON bakery_production_order_items (tenant_id, production_order_id);

ALTER TABLE bakery_production_order_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_production_order_items_tenant_isolation ON bakery_production_order_items;
CREATE POLICY bakery_production_order_items_tenant_isolation ON bakery_production_order_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_production_order_items TO pos_app;

-- ----------------------------------------------------------------------------
-- FEFO dispatch record (what completion actually consumed)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_production_consumption (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    production_order_id   uuid        NOT NULL REFERENCES bakery_production_orders (id) ON DELETE CASCADE,
    ingredient_product_id uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    batch_id              uuid        REFERENCES stock_batches (id) ON DELETE RESTRICT,
    qty                   numeric(14,3) NOT NULL CHECK (qty > 0),
    cost_paisa            bigint      NOT NULL CHECK (cost_paisa >= 0),
    is_optional           boolean     NOT NULL DEFAULT false,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_production_consumption_order
    ON bakery_production_consumption (tenant_id, production_order_id);

ALTER TABLE bakery_production_consumption ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_production_consumption_tenant_isolation ON bakery_production_consumption;
CREATE POLICY bakery_production_consumption_tenant_isolation ON bakery_production_consumption
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_production_consumption TO pos_app;

-- ----------------------------------------------------------------------------
-- The adjustment ledger gains the production-wastage reason (057's
-- inline CHECK enumerated the six codes; widen it — the ledger
-- itself is reused as-is, no new ledger). The DO block drops only
-- a CHECK that does not yet mention production_wastage, so a
-- re-run is a no-op.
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
       AND pg_get_constraintdef(oid) NOT LIKE '%production_wastage%'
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
            CHECK (reason_code IN ('damage', 'expiry', 'theft', 'correction', 'count_variance', 'other', 'production_wastage'));
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (159, 'Bakery production orders (Bakery + Department Store pack Phase B/D4): bakery_production_orders (PRD-n per tenant, draft → in_progress → completed | cancelled) + bakery_production_order_items (recipe-line snapshot at start) + bakery_production_consumption (FEFO dispatch record with cost snapshot; optional lines recorded with batch_id NULL, costed never deducted); RLS tenant-isolation on all three')
ON CONFLICT (version) DO NOTHING;
