-- ============================================================================
-- AsanTech POS — 069: Desi section inventory + stock demands (requisitions)
-- ============================================================================
-- Builds on 068. The owner's approved design (Oct 20, 2026 — from the
-- KKR restaurant owner's real working): the kitchen runs in SECTIONS
-- (Pakistani, Chinese, Shinwari, Tandoor, BBQ, Bar, Staff Food,
-- Front). Section staff raise a DEMAND ("this is running low / this is
-- finished") for their section; the owner/manager approves it, the
-- approved lines form a purchase list grouped by vendor, and receiving
-- the goods writes the stock into the ONE existing ledger.
--
--   inventory_sections  — tenant-scoped section list (seeded lazily
--     with the eight defaults on first read for a desi tenant; the
--     owner can add/rename/deactivate). "Store" is NOT a section: the
--     stock pool stays the single ledger it has always been (008).
--   ingredients.section_id — the ingredient's "home" section (tag
--     only — drives the My Section view, demand suggestions and the
--     section consumption report; the ledger never sees it).
--   ingredients.supplier_id — the ingredient's usual vendor. Vendors
--     ARE the existing suppliers table (017) — no parallel table.
--   users.section_id    — a staff member's ONE assigned section.
--   stock_demands       — a demand header: section, branch (the stock
--     pool its receive lands in), requester, status
--     pending → approved → received, or rejected (reason required).
--   stock_demand_lines  — ingredient + qty + urgency per line;
--     qty_received / unit_cost_paisa are filled at receive time.
--
-- Receiving a demand writes through the EXISTING purchase path
-- (lib/inventory.ts recordManualMovement, kind 'purchase') — no new
-- movement kind, no balance column, no change to any existing row's
-- meaning. Tables are tenant-scoped + hardened RLS like every table
-- since 017; the module itself is gated by the desi_section_inventory
-- feature key (desi tenants only) at the API layer.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Sections
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_sections (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    is_active  boolean     NOT NULL DEFAULT true,
    sort_order integer     NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_sections_tenant_name
    ON inventory_sections (tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_inventory_sections_tenant
    ON inventory_sections (tenant_id, is_active, sort_order, name);

ALTER TABLE inventory_sections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_sections_tenant_isolation ON inventory_sections;
CREATE POLICY inventory_sections_tenant_isolation ON inventory_sections
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Tags: ingredient's home section + usual vendor; staff member's section
-- ----------------------------------------------------------------------------
ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS section_id uuid NULL
    REFERENCES inventory_sections (id) ON DELETE SET NULL;

ALTER TABLE ingredients
    ADD COLUMN IF NOT EXISTS supplier_id uuid NULL
    REFERENCES suppliers (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_ingredients_tenant_section
    ON ingredients (tenant_id, section_id) WHERE section_id IS NOT NULL;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS section_id uuid NULL
    REFERENCES inventory_sections (id) ON DELETE SET NULL;

-- ----------------------------------------------------------------------------
-- Demands
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_demands (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id     uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    section_id    uuid        NOT NULL REFERENCES inventory_sections (id) ON DELETE CASCADE,
    requested_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    status        text        NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected', 'received')),
    note          text,
    reject_reason text,
    decided_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    decided_at    timestamptz,
    received_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    received_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stock_demands_tenant_status
    ON stock_demands (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_demands_tenant_section
    ON stock_demands (tenant_id, section_id, created_at DESC);

ALTER TABLE stock_demands ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_demands_tenant_isolation ON stock_demands;
CREATE POLICY stock_demands_tenant_isolation ON stock_demands
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS stock_demand_lines (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    demand_id       uuid        NOT NULL REFERENCES stock_demands (id) ON DELETE CASCADE,
    ingredient_id   uuid        NOT NULL REFERENCES ingredients (id) ON DELETE CASCADE,
    qty_requested   numeric(14,3) NOT NULL CHECK (qty_requested > 0),
    urgency         text        NOT NULL DEFAULT 'normal'
                    CHECK (urgency IN ('normal', 'running_low', 'finished')),
    qty_received    numeric(14,3) NULL CHECK (qty_received IS NULL OR qty_received >= 0),
    unit_cost_paisa integer     NULL CHECK (unit_cost_paisa IS NULL OR unit_cost_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_stock_demand_lines_tenant_demand
    ON stock_demand_lines (tenant_id, demand_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_demand_lines_demand_ingredient
    ON stock_demand_lines (demand_id, ingredient_id);

ALTER TABLE stock_demand_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_demand_lines_tenant_isolation ON stock_demand_lines;
CREATE POLICY stock_demand_lines_tenant_isolation ON stock_demand_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    inventory_sections, stock_demands, stock_demand_lines
    TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (69, 'Desi section inventory + stock demands: inventory_sections (tenant sections, seeded with Pakistani/Chinese/Shinwari/Tandoor/BBQ/Bar/Staff Food/Front), ingredients.section_id (home section tag) + ingredients.supplier_id (usual vendor — the existing suppliers table), users.section_id (staff assignment), stock_demands + stock_demand_lines (pending → approved → received / rejected; receiving writes through the existing purchase movement path — ledger unchanged)')
ON CONFLICT (version) DO NOTHING;
