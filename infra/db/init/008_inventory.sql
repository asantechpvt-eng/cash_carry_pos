-- ============================================================================
-- AsanTech POS — 008: Inventory (Phase 7, module M10)
-- ============================================================================
-- Builds on 001–007. The design rule of this module: THE LEDGER IS THE
-- TRUTH. `stock_movements` is an append-only ledger; current stock is
-- always SUM(qty_delta) per branch + ingredient — there is deliberately
-- NO cached balance column anywhere that could drift away from it.
--
--   ingredients     — what the kitchen consumes. `unit` is the DISPLAY
--                     unit (g/kg/ml/l/pcs); ALL storage is in BASE units
--                     (g, ml, pcs) — display conversion is UI sugar.
--                     cost_per_unit_paisa is the integer-paisa cost of
--                     ONE base unit (1 g, 1 ml, 1 pc).
--   recipes         — one recipe per (menu item, variant). A recipe with
--                     variant_id NULL is the item's base recipe; a
--                     variant recipe OVERRIDES it for that variant.
--   recipe_lines    — qty_per_unit of an ingredient (base units) needed
--                     to sell ONE unit of the item/variant.
--   stock_counts    — physical count sessions (open -> closed, one open
--                     per branch at a time). Closing snapshots the
--                     expected qty per counted line, computes the
--                     variance and posts it back into the ledger as a
--                     count_variance movement, so after a close the
--                     ledger and the shelf agree again.
--   stock_count_lines
--   stock_movements — the ledger. kind:
--                       purchase       stock in (+)
--                       adjustment     manual correction (+/-), reasoned
--                       wastage        spoilage/breakage (-), reasoned
--                       deduction      auto from a PAID sale (-)
--                       reversal       auto from a refund (+, mirrors a
--                                      deduction, refs the void row)
--                       count_variance posted at count close (+/-)
--                     unit_cost_paisa snapshots the ingredient's cost at
--                     write time; value_paisa = round(|qty| * cost)
--                     with the qty's sign, stored so COGS/variance
--                     reports are valued at the cost OF THE DAY, never
--                     at whatever the cost happens to be later.
--   orders.inventory_unmapped — the lines of a paid order that had NO
--                     recipe when the sale landed (Guarantee: coverage
--                     gaps are VISIBLE, never silent — the NOSH failure
--                     was 33% recipe coverage nobody could see).
--
-- Quantities are numeric (a recipe can call for 150.5 g); money stays
-- integer paisa, exactly as everywhere else.
--
-- Standing rules honoured (same as 001–007): tenant_id + hardened RLS on
-- every table, pos_app gets plain CRUD grants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Ingredients
-- ----------------------------------------------------------------------------
CREATE TABLE ingredients (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name                text        NOT NULL,
    unit                text        NOT NULL CHECK (unit IN ('g', 'kg', 'ml', 'l', 'pcs')),
    cost_per_unit_paisa integer     NOT NULL DEFAULT 0 CHECK (cost_per_unit_paisa >= 0),
    reorder_level       numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
    is_active           boolean     NOT NULL DEFAULT true,
    sort_order          integer     NOT NULL DEFAULT 0,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_ingredients_tenant_name
    ON ingredients (tenant_id, (lower(name)));
CREATE INDEX idx_ingredients_tenant ON ingredients (tenant_id, is_active, name);

ALTER TABLE ingredients ENABLE ROW LEVEL SECURITY;
CREATE POLICY ingredients_tenant_isolation ON ingredients
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Recipes — variant recipe (variant_id set) overrides the base recipe
-- (variant_id NULL) for that variant; deal components resolve through
-- their own items' base recipes at deduction time.
-- ----------------------------------------------------------------------------
CREATE TABLE recipes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    menu_item_id uuid       NOT NULL REFERENCES menu_items (id) ON DELETE CASCADE,
    variant_id  uuid        REFERENCES item_variants (id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_recipes_item_variant
    ON recipes (tenant_id, menu_item_id, (COALESCE(variant_id, '00000000-0000-0000-0000-000000000000'::uuid)));
CREATE INDEX idx_recipes_tenant_item ON recipes (tenant_id, menu_item_id);

ALTER TABLE recipes ENABLE ROW LEVEL SECURITY;
CREATE POLICY recipes_tenant_isolation ON recipes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE recipe_lines (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    recipe_id     uuid        NOT NULL REFERENCES recipes (id) ON DELETE CASCADE,
    ingredient_id uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    qty_per_unit  numeric(12,3) NOT NULL CHECK (qty_per_unit > 0),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, recipe_id, ingredient_id)
);
CREATE INDEX idx_recipe_lines_recipe ON recipe_lines (recipe_id);
CREATE INDEX idx_recipe_lines_ingredient ON recipe_lines (ingredient_id);

ALTER TABLE recipe_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY recipe_lines_tenant_isolation ON recipe_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Stock counts — a physical count session for one branch. Lines are
-- prefilled for every active ingredient at open; a line whose
-- counted_qty stays NULL was simply not counted and posts nothing.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_counts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    status     text        NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'closed')),
    opened_by  uuid        NOT NULL REFERENCES users (id),
    closed_by  uuid        REFERENCES users (id),
    closed_at  timestamptz,
    note       text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX uq_stock_counts_one_open_per_branch
    ON stock_counts (tenant_id, branch_id) WHERE status = 'open';
CREATE INDEX idx_stock_counts_tenant_branch ON stock_counts (tenant_id, branch_id, created_at DESC);

ALTER TABLE stock_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_counts_tenant_isolation ON stock_counts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE stock_count_lines (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    count_id             uuid        NOT NULL REFERENCES stock_counts (id) ON DELETE CASCADE,
    ingredient_id        uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    expected_qty         numeric(14,3),
    counted_qty          numeric(14,3) CHECK (counted_qty IS NULL OR counted_qty >= 0),
    variance_qty         numeric(14,3),
    variance_value_paisa integer,
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, count_id, ingredient_id)
);
CREATE INDEX idx_stock_count_lines_count ON stock_count_lines (count_id);
CREATE INDEX idx_stock_count_lines_ingredient ON stock_count_lines (ingredient_id);

ALTER TABLE stock_count_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_count_lines_tenant_isolation ON stock_count_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Stock movements — the append-only ledger. Written by: manual entries
-- (purchase / adjustment / wastage, reasoned, via the API), the payment
-- finalize hook (deduction at PAID, reversal at refund) and stock-count
-- closes (count_variance). Nothing else may write here, and rows are
-- never updated or deleted by the application.
-- ----------------------------------------------------------------------------
CREATE TABLE stock_movements (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    ingredient_id   uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    kind            text        NOT NULL
                    CHECK (kind IN ('purchase', 'adjustment', 'wastage',
                                    'deduction', 'reversal', 'count_variance')),
    qty_delta       numeric(14,3) NOT NULL CHECK (qty_delta <> 0),
    unit_cost_paisa integer     NOT NULL CHECK (unit_cost_paisa >= 0),
    value_paisa     integer     NOT NULL,
    order_id        uuid        REFERENCES orders (id) ON DELETE SET NULL,
    order_void_id   uuid        REFERENCES order_voids (id) ON DELETE SET NULL,
    stock_count_id  uuid        REFERENCES stock_counts (id) ON DELETE SET NULL,
    note            text,
    created_by      uuid        NOT NULL REFERENCES users (id),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_stock_movements_branch_ingredient
    ON stock_movements (tenant_id, branch_id, ingredient_id, created_at);
CREATE INDEX idx_stock_movements_order
    ON stock_movements (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_stock_movements_tenant_time
    ON stock_movements (tenant_id, created_at DESC);

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
CREATE POLICY stock_movements_tenant_isolation ON stock_movements
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Orders gain the coverage-honesty record: the sold lines that had no
-- recipe when the order was paid (rewritten by the deduction hook on
-- every finalize; [] when everything was mapped).
-- ----------------------------------------------------------------------------
ALTER TABLE orders
    ADD COLUMN inventory_unmapped jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all Phase 7 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  ingredients, recipes, recipe_lines,
  stock_counts, stock_count_lines, stock_movements
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (8, 'Phase 7: inventory — ingredients, recipes, append-only stock ledger, stock counts + variance (M10)')
ON CONFLICT (version) DO NOTHING;
