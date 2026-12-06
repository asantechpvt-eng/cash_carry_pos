-- ============================================================================
-- AsanTech POS — 167: Phase 1 stock truth (complete stock solution)
-- ============================================================================
-- Owner-approved plan (Nov 10 2026, complete-stock-store-plan-nov10.md
-- Phase 1): purchase orders, purchase suggestions (settings only —
-- the suggestion math lives in lib/retail-stock-health.ts), shelf-life
-- form field (column already exists since 156 — NO new column here),
-- per-product movement history + lot recall (read-only views over
-- tables that already exist — NO new tables), supplier ageing
-- (a view over supplier_transactions + GRNs — NO new table),
-- near-expiry markdown (batch-level percent + tenant rule), and the
-- stock-by-location matrix (read-only over stock_batches — NO table).
--
-- NEW tables (2): retail_purchase_orders + retail_purchase_order_items.
-- A PO records what was ordered from a supplier BEFORE goods arrive;
-- receiving a PO creates a GRN through the existing GRN machinery
-- (createGrn + receiveGrn in the same API transaction), so a purchase
-- can never be double-counted and stock lands through exactly one
-- path. PO status flow:
--   draft -> approved -> ordered -> partially_received -> received
--   (cancelled from draft/approved/ordered)
-- Approval is tenant-customizable: when tenant_settings
-- retail_po_approval_required is false, a draft goes straight to
-- "ordered" (approve is a no-op pass-through — the button still
-- shows, labelled so).
--
-- NEW columns:
--   stock_batches.markdown_percent — manual markdown on ONE batch
--     (NULL = none). The tenant markdown RULE (enabled/percent/
--     hours-before-expiry) lives in tenant_settings; the rule is
--     computed at read time, never stored on the batch, so turning
--     the rule off un-marks everything at once. A manual percent
--     always wins over the rule.
--   tenant_settings.retail_po_approval_required boolean DEFAULT true
--   tenant_settings.retail_reorder_enabled      boolean DEFAULT true
--   tenant_settings.retail_reorder_lead_days    integer DEFAULT 7
--   tenant_settings.retail_markdown_enabled     boolean DEFAULT false
--   tenant_settings.retail_markdown_percent     integer DEFAULT 20
--   tenant_settings.retail_markdown_hours_before_expiry integer DEFAULT 24
-- Defaults preserve behaviour for tenants that never open the
-- settings: POs need approval, suggestions are on, markdown is OFF
-- (manual-only by default — the owner turns the rule on).
--
-- Standing rules honoured (same as 001–162):
--   * tenant_id + hardened RLS from 002.
--   * All money is integer paisa (bigint).
--   * Quantities are numeric(14,3), matching stock_batches.
--   * Retail gating is app-layer (035): requireFeature("retail_catalog").
-- ============================================================================

CREATE TABLE retail_purchase_orders (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id        uuid        REFERENCES branches (id) ON DELETE SET NULL,
    supplier_id      uuid        REFERENCES suppliers (id) ON DELETE SET NULL,
    supplier_name    text        NOT NULL,
    po_no            text        NOT NULL,
    status           text        NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'approved', 'ordered', 'partially_received', 'received', 'cancelled')),
    total_cost_paisa bigint      NOT NULL DEFAULT 0 CHECK (total_cost_paisa >= 0),
    note             text,
    created_by       uuid        REFERENCES users (id) ON DELETE SET NULL,
    approved_by      uuid        REFERENCES users (id) ON DELETE SET NULL,
    approved_at      timestamptz,
    ordered_at       timestamptz,
    received_at      timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, po_no)
);
CREATE INDEX idx_retail_pos_tenant ON retail_purchase_orders (tenant_id);
CREATE INDEX idx_retail_pos_tenant_status
    ON retail_purchase_orders (tenant_id, status, created_at DESC);
CREATE INDEX idx_retail_pos_supplier ON retail_purchase_orders (tenant_id, supplier_id);

ALTER TABLE retail_purchase_orders ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_purchase_orders_tenant_isolation ON retail_purchase_orders
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_purchase_order_items (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    po_id       uuid        NOT NULL REFERENCES retail_purchase_orders (id) ON DELETE CASCADE,
    product_id  uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    qty         numeric(14,3) NOT NULL CHECK (qty > 0),
    -- Quantity already received against this line (across all GRNs
    -- raised from this PO). Never exceeds qty; the API enforces it.
    qty_received numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
    cost_paisa  bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    batch_no    text,
    expiry_date date,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_poi_tenant ON retail_purchase_order_items (tenant_id);
CREATE INDEX idx_retail_poi_po ON retail_purchase_order_items (po_id);
CREATE INDEX idx_retail_poi_product ON retail_purchase_order_items (product_id);

ALTER TABLE retail_purchase_order_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_purchase_order_items_tenant_isolation ON retail_purchase_order_items
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- A PO's receipt is recorded on the GRN it raised, so the ledger
-- and the PO can always be reconciled: grn -> po, never the reverse.
ALTER TABLE retail_grns
    ADD COLUMN IF NOT EXISTS po_id uuid REFERENCES retail_purchase_orders (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_grns_po ON retail_grns (tenant_id, po_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_purchase_orders, retail_purchase_order_items
TO pos_app;

-- Manual markdown on one batch (NULL = no markdown). The tenant
-- rule is computed at read time (lib/retail-markdown.ts) and never
-- stored here, so switching the rule off clears every rule markdown
-- at once; a manual percent always wins over the rule.
ALTER TABLE stock_batches
    ADD COLUMN IF NOT EXISTS markdown_percent integer CHECK (markdown_percent BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS markdown_note text;

-- Phase 1 settings (tenant-customizable, all with safe defaults).
ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_po_approval_required boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS retail_reorder_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS retail_reorder_lead_days integer NOT NULL DEFAULT 7 CHECK (retail_reorder_lead_days BETWEEN 0 AND 365),
    ADD COLUMN IF NOT EXISTS retail_markdown_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_markdown_percent integer NOT NULL DEFAULT 20 CHECK (retail_markdown_percent BETWEEN 0 AND 100),
    ADD COLUMN IF NOT EXISTS retail_markdown_hours_before_expiry integer NOT NULL DEFAULT 24 CHECK (retail_markdown_hours_before_expiry BETWEEN 1 AND 720);

INSERT INTO _meta.schema_version (version, description)
VALUES (167, 'Phase 1 stock truth: retail_purchase_orders + retail_purchase_order_items (draft/approved/ordered/partially_received/received/cancelled, per-tenant PO-<n>, GRN-linked receipt via retail_grns.po_id) + stock_batches.markdown_percent/markdown_note + tenant_settings Phase 1 columns (po approval, reorder, markdown rule) — RLS tenant-isolated; grants to pos_app')
ON CONFLICT (version) DO NOTHING;
