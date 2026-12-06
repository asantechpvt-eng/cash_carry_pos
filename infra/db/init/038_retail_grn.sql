-- ============================================================================
-- AsanTech POS — 038: Retail GRN receiving (Retail POS C1, stock step)
-- ============================================================================
-- Builds on 036 (products / product_units / stock_batches) and 017
-- (suppliers). Two NEW tenant-owned tables; no existing table is altered:
--
--   retail_grns       — a goods-received note header for retail stock.
--                       Status flow: draft -> received. Receiving is done
--                       by the API (POST /api/retail/grns/[id]/receive) in
--                       ONE transaction — deliberately NOT a SQL trigger,
--                       so the batch-merge rule stays readable/testable app
--                       code (lib/retail-stock.ts) and a failed receive
--                       rolls the whole note back.
--   retail_grn_items  — the lines of a note: product, quantity in the
--                       product's BASE units, cost per base unit (integer
--                       paisa), and the batch / expiry the stock lands in.
--
-- SUPPLIER CHOICE (documented, per brief): the restaurant `suppliers`
-- table (017: id, tenant_id, name, is_active, ...) fits retail receiving
-- as-is, so retail_grns.supplier_id is a NULLABLE FK to it. Because a
-- supplier can later be renamed or deactivated, the header ALSO stores
-- supplier_name as a plain-text snapshot taken at creation time; a GRN
-- created from free text simply leaves supplier_id NULL. The snapshot
-- is what list screens and printouts show.
--
-- GRN NUMBER: grn_no is unique PER TENANT ('GRN-1', 'GRN-2', ...). It is
-- assigned by the API at draft creation inside the same transaction,
-- serialised by locking the tenant's own row — no global sequence, so
-- two tenants never share a numbering space.
--
-- Standing rules honoured (same as 001–037):
--   * tenant_id + hardened RLS from 002:
--       tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
--   * All money is integer paisa (bigint, matching 036).
--   * Quantities are numeric(14,3), matching stock_batches.qty_on_hand
--     in 036 (weighted goods are counted fractionally).
--   * Retail gating is app-layer (035): requireFeature("retail_catalog")
--     runs the business-type gate first; RLS here is tenant isolation only.
-- ============================================================================

CREATE TABLE retail_grns (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id        uuid        REFERENCES branches (id) ON DELETE SET NULL,
    supplier_id      uuid        REFERENCES suppliers (id) ON DELETE SET NULL,
    supplier_name    text        NOT NULL,
    grn_no           text        NOT NULL,
    status           text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'received')),
    received_by      uuid        REFERENCES users (id) ON DELETE SET NULL,
    received_at      timestamptz,
    total_cost_paisa bigint      NOT NULL DEFAULT 0 CHECK (total_cost_paisa >= 0),
    created_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, grn_no)
);
CREATE INDEX idx_retail_grns_tenant ON retail_grns (tenant_id);
CREATE INDEX idx_retail_grns_tenant_status
    ON retail_grns (tenant_id, status, created_at DESC);

ALTER TABLE retail_grns ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_grns_tenant_isolation ON retail_grns
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_grn_items (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    grn_id      uuid        NOT NULL REFERENCES retail_grns (id) ON DELETE CASCADE,
    product_id  uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty         numeric(14,3) NOT NULL CHECK (qty > 0),
    -- Cost per BASE unit, integer paisa. Line total = round(qty * cost_paisa).
    cost_paisa  bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    -- Batch the stock lands in. NULL/empty at receive time is stored on the
    -- stock_batches row as 'NO-BATCH' (stock_batches.batch_no is NOT NULL
    -- in 036); the line itself keeps the value exactly as entered.
    batch_no    text,
    expiry_date date,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_grn_items_tenant ON retail_grn_items (tenant_id);
CREATE INDEX idx_retail_grn_items_grn ON retail_grn_items (grn_id);
CREATE INDEX idx_retail_grn_items_product ON retail_grn_items (product_id);

ALTER TABLE retail_grn_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_grn_items_tenant_isolation ON retail_grn_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_grns, retail_grn_items
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (38, 'Retail GRN receiving (Retail POS C1 stock): retail_grns (per-tenant grn_no, draft/received, nullable supplier_id FK to 017 suppliers + supplier_name snapshot, nullable branch, total_cost_paisa) + retail_grn_items (product, qty numeric, cost per base unit paisa, batch_no, expiry_date) — RLS tenant-isolated; receiving merges into 036 stock_batches in the API transaction, not triggers')
ON CONFLICT (version) DO NOTHING;
