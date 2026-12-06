-- ============================================================================
-- AsanTech POS — 158: Bakery recipes / BOM (Bakery + Department Store
-- pack, Phase B/D4, Step 1)
-- ============================================================================
-- Spec §4.2 / §5 (spec migration 149 — D1 shift spec 149 → file 148;
-- Nov 9 merge renumber 148 → 158, spec 150 → file 159). The karkhana module is
-- bakery-only (business_type = 'bakery', feature key
-- bakery_karkhana); it does NOT touch the restaurant inventory /
-- recipes module, which is gated OFF for bakery by design.
--
--   bakery_recipes — one recipe per finished product:
--     finished_product_id must be is_sellable = true (enforced in
--       the API, not by CHECK — the rule stays readable/testable
--       like the transfer state machine; a CHECK cannot see the
--       other table's flag anyway).
--     yield_qty / yield_unit (e.g. 20 pieces per recipe),
--     notes, is_active. One ACTIVE recipe per finished product:
--       partial unique index on active rows (an inactive recipe
--       never blocks a new active one).
--   bakery_recipe_lines — the BOM:
--     ingredient_product_id must be is_sellable = false (API rule,
--       same reason as above). qty_per_yield, unit,
--       is_optional (default false): optional lines are costed but
--       never stock-deducted — the restaurant "Other lines" COGS
--       rule (054/055). See the D4 build notes for the account.
--     UNIQUE (recipe_id, ingredient_product_id): a recipe lists an
--       ingredient once.
--   Cost preview = SUM ingredient qty x current FEFO batch cost,
--     computed in the API and shown on the recipe page, never stored
--     as a price.
--   Changing a recipe never rewrites history: production snapshots
--     the lines at START into bakery_production_order_items (159).
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; quantities numeric(14,3); money integer paisa.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Recipes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_recipes (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    finished_product_id uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    name                text        NOT NULL,
    yield_qty           numeric(14,3) NOT NULL CHECK (yield_qty > 0),
    yield_unit          text        NOT NULL DEFAULT 'piece',
    notes               text,
    is_active           boolean     NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
-- One ACTIVE recipe per finished product per tenant. Inactive rows
-- never collide, so a superseded recipe stays readable as history.
CREATE UNIQUE INDEX IF NOT EXISTS uq_bakery_recipes_active_finished
    ON bakery_recipes (tenant_id, finished_product_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_bakery_recipes_tenant_finished
    ON bakery_recipes (tenant_id, finished_product_id, is_active);

ALTER TABLE bakery_recipes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_recipes_tenant_isolation ON bakery_recipes;
CREATE POLICY bakery_recipes_tenant_isolation ON bakery_recipes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_recipes TO pos_app;

-- ----------------------------------------------------------------------------
-- Recipe lines (BOM)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_recipe_lines (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id             uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    recipe_id             uuid        NOT NULL REFERENCES bakery_recipes (id) ON DELETE CASCADE,
    ingredient_product_id uuid        NOT NULL REFERENCES products (id) ON DELETE RESTRICT,
    qty_per_yield         numeric(14,3) NOT NULL CHECK (qty_per_yield > 0),
    unit                  text        NOT NULL DEFAULT '',
    is_optional           boolean     NOT NULL DEFAULT false,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    UNIQUE (recipe_id, ingredient_product_id)
);
CREATE INDEX IF NOT EXISTS idx_bakery_recipe_lines_recipe
    ON bakery_recipe_lines (tenant_id, recipe_id);

ALTER TABLE bakery_recipe_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_recipe_lines_tenant_isolation ON bakery_recipe_lines;
CREATE POLICY bakery_recipe_lines_tenant_isolation ON bakery_recipe_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_recipe_lines TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (158, 'Bakery recipes / BOM (Bakery + Department Store pack Phase B/D4): bakery_recipes (one active recipe per finished product via partial unique index) + bakery_recipe_lines (ingredient must be is_sellable=false, enforced in the API; is_optional lines are costed but never stock-deducted); RLS tenant-isolation on both')
ON CONFLICT (version) DO NOTHING;
