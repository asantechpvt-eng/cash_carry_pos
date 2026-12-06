-- ============================================================================
-- AsanTech POS — 017: Inventory extras — suppliers, purchase orders,
-- goods receipts (GRN), branch transfers, production / batching
-- ============================================================================
-- Builds on 001–016. The five master-plan inventory extras that were
-- still missing after the Phase 7 core (008):
--
--   suppliers            — who stock is bought from.
--   purchase_orders      — an order placed with a supplier for ONE
--   purchase_order_lines   receiving branch; lines carry the agreed
--                          per-base-unit cost (integer paisa).
--   goods_receipts       — one row per RECEIVE event (GRN) against a
--   goods_receipt_lines    PO; received-so-far per PO line is always
--                          SUM(goods_receipt_lines.qty_base) — never a
--                          cached counter on the PO line itself.
--   branch_transfers     — stock moved between branches. A transfer
--   branch_transfer_lines  executes ATOMICALLY at creation (no draft
--                          state): the API writes the paired ledger
--                          movements in the same transaction, so a
--                          transfer row with status 'completed' always
--                          has its movements, and vice versa.
--   production_recipes   — "make X from Y": one output ingredient
--   production_recipe_lines produced per batch, consuming input lines.
--   production_runs      — one execution of a production recipe in a
--                          branch for N batches.
--
-- THE LEDGER IS STILL THE TRUTH (008): every stock effect of every
-- flow above is a stock_movements row — purchase (GRN), transfer_out /
-- transfer_in, production_out / production_in. There is NO balance
-- column on any new table, and current stock stays SUM(qty_delta).
--
-- Movement references: stock_movements already carries order_id /
-- order_void_id / stock_count_id for its original writers. The new
-- writers need a generic pointer, so this migration adds nullable
-- ref_type / ref_id columns ('purchase_order', 'branch_transfer',
-- 'production_run') — the paired transfer movements and the production
-- movements all share their document's id as ref_id, which is what
-- makes a transfer auditable as one event from the ledger alone.
--
-- Money stays integer paisa per BASE unit everywhere (008); quantities
-- are numeric(14,3) in base units, exactly like stock_movements /
-- stock_count_lines (recipe-style per-unit quantities use
-- numeric(12,3), exactly like recipe_lines).
--
-- Standing rules honoured (same as 001–016): tenant_id + hardened RLS
-- on every table, pos_app gets plain CRUD grants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- stock_movements: new kinds + generic document reference
-- ----------------------------------------------------------------------------
ALTER TABLE stock_movements
    DROP CONSTRAINT IF EXISTS stock_movements_kind_check;
ALTER TABLE stock_movements
    ADD CONSTRAINT stock_movements_kind_check
    CHECK (kind IN ('purchase', 'adjustment', 'wastage',
                    'deduction', 'reversal', 'count_variance',
                    'transfer_out', 'transfer_in',
                    'production_out', 'production_in'));
ALTER TABLE stock_movements
    ADD COLUMN IF NOT EXISTS ref_type text,
    ADD COLUMN IF NOT EXISTS ref_id   uuid;
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref
    ON stock_movements (ref_type, ref_id) WHERE ref_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Suppliers
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS suppliers (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name         text        NOT NULL,
    contact_name text,
    phone        text,
    email        text,
    address      text,
    notes        text,
    is_active    boolean     NOT NULL DEFAULT true,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON suppliers (tenant_id, is_active, name);

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppliers_tenant_isolation ON suppliers;
CREATE POLICY suppliers_tenant_isolation ON suppliers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Purchase orders — header + lines. Status is advanced ONLY by the
-- receive flow (draft -> ordered -> partially_received -> received)
-- or an explicit cancel from draft/ordered.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS purchase_orders (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    supplier_id uuid        NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
    branch_id   uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    status      text        NOT NULL DEFAULT 'draft'
                CHECK (status IN ('draft', 'ordered', 'partially_received',
                                  'received', 'cancelled')),
    expected_on date,
    notes       text,
    created_by  uuid        NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant
    ON purchase_orders (tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier
    ON purchase_orders (supplier_id);

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_orders_tenant_isolation ON purchase_orders;
CREATE POLICY purchase_orders_tenant_isolation ON purchase_orders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    po_id           uuid        NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
    ingredient_id   uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    qty_base        numeric(14,3) NOT NULL CHECK (qty_base > 0),
    unit_cost_paisa bigint      NOT NULL CHECK (unit_cost_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, po_id, ingredient_id)
);
CREATE INDEX IF NOT EXISTS idx_po_lines_po ON purchase_order_lines (po_id);
CREATE INDEX IF NOT EXISTS idx_po_lines_ingredient ON purchase_order_lines (ingredient_id);

ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_order_lines_tenant_isolation ON purchase_order_lines;
CREATE POLICY purchase_order_lines_tenant_isolation ON purchase_order_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Goods receipts (GRN) — one header per receive event against a PO,
-- one line per PO line received in that event. Received-so-far per PO
-- line = SUM(goods_receipt_lines.qty_base) joined through receipts.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS goods_receipts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    po_id      uuid        NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    note       text,
    created_by uuid        NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_goods_receipts_po ON goods_receipts (po_id, created_at DESC);

ALTER TABLE goods_receipts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS goods_receipts_tenant_isolation ON goods_receipts;
CREATE POLICY goods_receipts_tenant_isolation ON goods_receipts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS goods_receipt_lines (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    receipt_id  uuid        NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
    po_line_id  uuid        NOT NULL REFERENCES purchase_order_lines (id) ON DELETE CASCADE,
    qty_base    numeric(14,3) NOT NULL CHECK (qty_base > 0),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, receipt_id, po_line_id)
);
CREATE INDEX IF NOT EXISTS idx_grn_lines_receipt ON goods_receipt_lines (receipt_id);
CREATE INDEX IF NOT EXISTS idx_grn_lines_po_line ON goods_receipt_lines (po_line_id);

ALTER TABLE goods_receipt_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS goods_receipt_lines_tenant_isolation ON goods_receipt_lines;
CREATE POLICY goods_receipt_lines_tenant_isolation ON goods_receipt_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Branch transfers — header + lines. Executed atomically at creation:
-- status is 'completed' from birth (or 'cancelled' is reserved for a
-- future reversal flow; nothing writes it in this pass). The line's
-- unit_cost_paisa snapshots the SOURCE branch's stock cost basis for
-- the ingredient (see lib/inventory-extras.ts: the ingredient's
-- standing cost_per_unit_paisa — the same basis fetchStockLevels
-- values branch stock at today), so the transfer is value-neutral in
-- total: transfer_out and transfer_in carry the same unit cost.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS branch_transfers (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    from_branch_id uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    to_branch_id   uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    status         text        NOT NULL DEFAULT 'completed'
                   CHECK (status IN ('completed', 'cancelled')),
    note           text,
    created_by     uuid        NOT NULL REFERENCES users (id),
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (from_branch_id <> to_branch_id)
);
CREATE INDEX IF NOT EXISTS idx_branch_transfers_tenant
    ON branch_transfers (tenant_id, created_at DESC);

ALTER TABLE branch_transfers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_transfers_tenant_isolation ON branch_transfers;
CREATE POLICY branch_transfers_tenant_isolation ON branch_transfers
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS branch_transfer_lines (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    transfer_id     uuid        NOT NULL REFERENCES branch_transfers (id) ON DELETE CASCADE,
    ingredient_id   uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    qty_base        numeric(14,3) NOT NULL CHECK (qty_base > 0),
    unit_cost_paisa bigint      NOT NULL CHECK (unit_cost_paisa >= 0),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, transfer_id, ingredient_id)
);
CREATE INDEX IF NOT EXISTS idx_transfer_lines_transfer ON branch_transfer_lines (transfer_id);
CREATE INDEX IF NOT EXISTS idx_transfer_lines_ingredient ON branch_transfer_lines (ingredient_id);

ALTER TABLE branch_transfer_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_transfer_lines_tenant_isolation ON branch_transfer_lines;
CREATE POLICY branch_transfer_lines_tenant_isolation ON branch_transfer_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Production / batching — a production recipe makes ONE output
-- ingredient from input ingredients, per batch. A run executes N
-- batches in one branch: inputs leave as production_out, the output
-- arrives as production_in at a unit cost computed from the actual
-- input costs consumed (see lib/inventory-extras.ts).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS production_recipes (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name                text        NOT NULL,
    output_ingredient_id uuid       NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    output_qty_base     numeric(14,3) NOT NULL CHECK (output_qty_base > 0),
    notes               text,
    is_active           boolean     NOT NULL DEFAULT true,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_production_recipes_tenant
    ON production_recipes (tenant_id, is_active, name);

ALTER TABLE production_recipes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS production_recipes_tenant_isolation ON production_recipes;
CREATE POLICY production_recipes_tenant_isolation ON production_recipes
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS production_recipe_lines (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    recipe_id     uuid        NOT NULL REFERENCES production_recipes (id) ON DELETE CASCADE,
    ingredient_id uuid        NOT NULL REFERENCES ingredients (id) ON DELETE RESTRICT,
    qty_base      numeric(12,3) NOT NULL CHECK (qty_base > 0),
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, recipe_id, ingredient_id)
);
CREATE INDEX IF NOT EXISTS idx_production_recipe_lines_recipe ON production_recipe_lines (recipe_id);
CREATE INDEX IF NOT EXISTS idx_production_recipe_lines_ingredient ON production_recipe_lines (ingredient_id);

ALTER TABLE production_recipe_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS production_recipe_lines_tenant_isolation ON production_recipe_lines;
CREATE POLICY production_recipe_lines_tenant_isolation ON production_recipe_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS production_runs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    recipe_id       uuid        NOT NULL REFERENCES production_recipes (id) ON DELETE RESTRICT,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    batches         numeric(12,3) NOT NULL DEFAULT 1 CHECK (batches > 0),
    output_qty_base numeric(14,3) NOT NULL CHECK (output_qty_base > 0),
    unit_cost_paisa bigint      NOT NULL CHECK (unit_cost_paisa >= 0),
    created_by      uuid        NOT NULL REFERENCES users (id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_production_runs_tenant
    ON production_runs (tenant_id, branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_production_runs_recipe ON production_runs (recipe_id);

ALTER TABLE production_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS production_runs_tenant_isolation ON production_runs;
CREATE POLICY production_runs_tenant_isolation ON production_runs
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all 017 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  suppliers,
  purchase_orders, purchase_order_lines,
  goods_receipts, goods_receipt_lines,
  branch_transfers, branch_transfer_lines,
  production_recipes, production_recipe_lines, production_runs
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (17, 'Inventory extras: suppliers, purchase orders + goods receipts (GRN), branch transfers, production/batching; stock_movements gains transfer_out/transfer_in/production_out/production_in kinds + generic ref_type/ref_id — all stock effects stay ledger movements, stock remains SUM(qty_delta)')
ON CONFLICT (version) DO NOTHING;
