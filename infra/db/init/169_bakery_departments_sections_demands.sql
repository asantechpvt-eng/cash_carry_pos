-- ============================================================================
-- AsanTech POS — 169: Bakery departments-as-sections + karigar demand +
-- section-wise recipes + section (department) stock (Bakery Sections
-- build, Nov 2026)
-- ============================================================================
-- Owner decision (10 Nov 17:24 PKT, overrides spec §3.4): DEPARTMENTS
-- ARE THE SECTIONS — no new bakery_sections entity. A department is
-- both the shop group and the karkhana production team: a karigar is
-- assigned to a department, recipes are stored per department,
-- demands are raised per department, and raw stock is issued per
-- department. Everything else follows spec
-- hidden_files/bakery-sections-demand/spec-nov10.md (§4 demand
-- workflow, §5 section-wise recipes, §6 section stock, §8 popups).
--
--   departments.is_production_section — a department that is a
--     production team (default true; the owner switches OFF a
--     packaged-goods department such as General Store).
--   users.bakery_department_id — the karigar's ONE assigned
--     department (NULL = none; a karigar with none cannot raise a
--     demand until the owner assigns one). users.section_id is the
--     RESTAURANT section column (inventory_sections) and is NOT
--     reused — same column cannot point at two tables.
--   bakery_recipes.department_id — stored (not derived): the recipe
--     lives in a department. Backfilled from the finished product's
--     own department_id (a recipe's product already belongs to a
--     department), so existing recipes land in the right section
--     without the owner re-tagging them.
--   bakery_production_orders.department_id — snapshotted from the
--     recipe at create/start; the order remembers where it was made.
--   bakery_demands + bakery_demand_lines — pending → approved →
--     issued, or pending → rejected (reason required). An approved
--     demand is issued exactly once; rejected/issued is final.
--     Nobody decides their own demand. The approver trims
--     quantities before approving (qty_approved). Bakery demands
--     trigger an ISSUE from karkhana raw stock, never a purchase,
--     never a receive.
--   bakery_demand_templates + lines — a department's standing order,
--     re-raised in one tap; shortfall re-demand links via
--     bakery_demands.parent_demand_id.
--   bakery_department_stock_movements — the section-stock LEDGER.
--     Balances are computed (SUM(qty)), never a stored column.
--     kind issue/return/consume/adjust/wastage; qty is signed by
--     kind (issue +, return/consume/wastage −, adjust ± delta).
--     source_movement_id links a consume/return row to the issue
--     slice it draws from, so FEFO-within-the-department is exact
--     and COGS keeps its batch lineage.
--   tenant_settings — demand approval mode + auto-approve limit +
--     shortfall re-demand toggle + karigar stock visibility.
--   bakery_custom_values.record_type — CHECK widened with
--     'department' + 'demand' (the 163 custom-fields pattern).
--
-- Standing rules honoured: tenant_id + RLS with the hardened policy
-- shape from 002; quantities numeric(14,3); money integer paisa;
-- no backfill except the recipe-department backfill above (which
-- only copies a link the finished product already has).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Departments gain the production-section flag.
-- ----------------------------------------------------------------------------
ALTER TABLE departments
    ADD COLUMN IF NOT EXISTS is_production_section boolean NOT NULL DEFAULT true;

-- ----------------------------------------------------------------------------
-- Karigar assignment: one department per karigar.
-- ----------------------------------------------------------------------------
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS bakery_department_id uuid
        REFERENCES departments (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_users_tenant_bakery_department
    ON users (tenant_id, bakery_department_id)
    WHERE bakery_department_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Recipes live in a department (stored, not derived).
-- ----------------------------------------------------------------------------
ALTER TABLE bakery_recipes
    ADD COLUMN IF NOT EXISTS department_id uuid
        REFERENCES departments (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_bakery_recipes_tenant_department
    ON bakery_recipes (tenant_id, department_id, is_active);
-- Backfill: a recipe inherits its finished product's department, so
-- the four demo recipes land in Cakes/Bread without re-tagging.
UPDATE bakery_recipes r
   SET department_id = p.department_id
  FROM products p
 WHERE p.id = r.finished_product_id
   AND r.department_id IS NULL
   AND p.department_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Production orders snapshot their department.
-- ----------------------------------------------------------------------------
ALTER TABLE bakery_production_orders
    ADD COLUMN IF NOT EXISTS department_id uuid
        REFERENCES departments (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_bakery_production_orders_tenant_department
    ON bakery_production_orders (tenant_id, department_id, status);

-- ----------------------------------------------------------------------------
-- Demands.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_demands (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id           uuid        REFERENCES branches (id) ON DELETE CASCADE,
    department_id       uuid        NOT NULL REFERENCES departments (id) ON DELETE CASCADE,
    requested_by        uuid        REFERENCES users (id) ON DELETE SET NULL,
    status              text        NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'issued')),
    note                text,
    reject_reason       text,
    decided_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    decided_at          timestamptz,
    issued_by           uuid        REFERENCES users (id) ON DELETE SET NULL,
    issued_at           timestamptz,
    parent_demand_id    uuid        REFERENCES bakery_demands (id) ON DELETE SET NULL,
    auto_approved       boolean     NOT NULL DEFAULT false,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_demands_tenant_department
    ON bakery_demands (tenant_id, department_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bakery_demands_tenant_requested
    ON bakery_demands (tenant_id, requested_by, created_at DESC);

ALTER TABLE bakery_demands ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_demands_tenant_isolation ON bakery_demands;
CREATE POLICY bakery_demands_tenant_isolation ON bakery_demands
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_demands TO pos_app;

CREATE TABLE IF NOT EXISTS bakery_demand_lines (
    id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    demand_id                   uuid        NOT NULL REFERENCES bakery_demands (id) ON DELETE CASCADE,
    raw_material_product_id     uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty_requested               numeric(14,3) NOT NULL CHECK (qty_requested > 0),
    qty_approved                numeric(14,3) CHECK (qty_approved IS NULL OR qty_approved >= 0),
    qty_issued                  numeric(14,3) CHECK (qty_issued IS NULL OR qty_issued >= 0),
    urgency                     text        NOT NULL DEFAULT 'normal'
        CHECK (urgency IN ('normal', 'running_low', 'finished')),
    unit                        text        NOT NULL DEFAULT '',
    created_at                  timestamptz NOT NULL DEFAULT now(),
    updated_at                  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (demand_id, raw_material_product_id)
);
CREATE INDEX IF NOT EXISTS idx_bakery_demand_lines_demand
    ON bakery_demand_lines (tenant_id, demand_id);

ALTER TABLE bakery_demand_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_demand_lines_tenant_isolation ON bakery_demand_lines;
CREATE POLICY bakery_demand_lines_tenant_isolation ON bakery_demand_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_demand_lines TO pos_app;

-- ----------------------------------------------------------------------------
-- Demand templates (a department's standing order).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_demand_templates (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    department_id       uuid        NOT NULL REFERENCES departments (id) ON DELETE CASCADE,
    name                text        NOT NULL,
    created_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, department_id, name)
);
CREATE INDEX IF NOT EXISTS idx_bakery_demand_templates_tenant_department
    ON bakery_demand_templates (tenant_id, department_id);

ALTER TABLE bakery_demand_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_demand_templates_tenant_isolation ON bakery_demand_templates;
CREATE POLICY bakery_demand_templates_tenant_isolation ON bakery_demand_templates
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_demand_templates TO pos_app;

CREATE TABLE IF NOT EXISTS bakery_demand_template_lines (
    id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id                   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    template_id                 uuid        NOT NULL REFERENCES bakery_demand_templates (id) ON DELETE CASCADE,
    raw_material_product_id     uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty                         numeric(14,3) NOT NULL CHECK (qty > 0),
    urgency                     text        NOT NULL DEFAULT 'normal'
        CHECK (urgency IN ('normal', 'running_low', 'finished')),
    UNIQUE (template_id, raw_material_product_id)
);
CREATE INDEX IF NOT EXISTS idx_bakery_demand_template_lines_template
    ON bakery_demand_template_lines (tenant_id, template_id);

ALTER TABLE bakery_demand_template_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_demand_template_lines_tenant_isolation ON bakery_demand_template_lines;
CREATE POLICY bakery_demand_template_lines_tenant_isolation ON bakery_demand_template_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_demand_template_lines TO pos_app;

-- ----------------------------------------------------------------------------
-- Department stock ledger — the balance is SUM(qty), never a column.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bakery_department_stock_movements (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    department_id       uuid        NOT NULL REFERENCES departments (id) ON DELETE CASCADE,
    product_id          uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty                 numeric(14,3) NOT NULL,
    kind                text        NOT NULL
        CHECK (kind IN ('issue', 'return', 'consume', 'adjust', 'wastage')),
    batch_id            uuid        REFERENCES stock_batches (id) ON DELETE SET NULL,
    unit_cost_paisa     int         CHECK (unit_cost_paisa IS NULL OR unit_cost_paisa >= 0),
    source_movement_id  uuid        REFERENCES bakery_department_stock_movements (id) ON DELETE SET NULL,
    ref_type            text        CHECK (ref_type IS NULL OR ref_type IN ('demand', 'production_order', 'manual', 'transfer', 'count')),
    ref_id              uuid,
    note                text,
    created_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bakery_dept_stock_tenant_dept_product
    ON bakery_department_stock_movements (tenant_id, department_id, product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bakery_dept_stock_source
    ON bakery_department_stock_movements (tenant_id, source_movement_id)
    WHERE source_movement_id IS NOT NULL;

ALTER TABLE bakery_department_stock_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bakery_department_stock_movements_tenant_isolation ON bakery_department_stock_movements;
CREATE POLICY bakery_department_stock_movements_tenant_isolation ON bakery_department_stock_movements
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON bakery_department_stock_movements TO pos_app;

-- ----------------------------------------------------------------------------
-- Demand settings (tenant_settings columns).
-- ----------------------------------------------------------------------------
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS bakery_demand_approval_mode text NOT NULL DEFAULT 'required',
    ADD COLUMN IF NOT EXISTS bakery_demand_auto_approve_limit_paisa int,
    ADD COLUMN IF NOT EXISTS bakery_demand_shortfall_redemand boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS bakery_section_stock_visible_to_karigar boolean NOT NULL DEFAULT true;

-- ----------------------------------------------------------------------------
-- Custom fields: 'department' + 'demand' record types (163 pattern).
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'bakery_custom_values'::regclass
           AND conname = 'bakery_custom_values_record_type_check'
    ) THEN
        ALTER TABLE bakery_custom_values
            DROP CONSTRAINT bakery_custom_values_record_type_check;
    END IF;
END $$;
ALTER TABLE bakery_custom_values
    ADD CONSTRAINT bakery_custom_values_record_type_check
    CHECK (record_type IN ('raw_material', 'recipe', 'production_order', 'department', 'demand'));

INSERT INTO _meta.schema_version (version, description)
VALUES (169, 'Bakery departments-as-sections + karigar demand + section stock (owner decision 10 Nov 17:24: departments ARE the sections, no bakery_sections table): departments.is_production_section; users.bakery_department_id; bakery_recipes.department_id (backfilled from finished product department); bakery_production_orders.department_id; bakery_demands + lines (pending→approved→issued / rejected, issue from karkhana stock, never receive); bakery_demand_templates + lines; bakery_department_stock_movements ledger (balances computed, FEFO slices via source_movement_id); tenant_settings demand columns; bakery_custom_values record_type +department +demand')
ON CONFLICT (version) DO NOTHING;
