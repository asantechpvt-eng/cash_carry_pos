-- ============================================================================
-- AsanTech POS — 059: Retail purchase returns / RTV (Wave 1, d3)
-- ============================================================================
-- Return-to-vendor records. The header snapshots the supplier name
-- exactly like retail_grns (038): supplier_id is a nullable FK to the
-- shared suppliers table, supplier_name is the display snapshot.
-- Status flow: draft -> sent. Sending deducts the stock (chosen batch,
-- or FEFO pooled when no batch is named) and the total claim stands
-- as the amount claimable from the supplier.
-- ============================================================================

CREATE TABLE retail_purchase_returns (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    supplier_id       uuid        REFERENCES suppliers (id) ON DELETE SET NULL,
    supplier_name     text        NOT NULL,
    return_no         text        NOT NULL,
    status            text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent')),
    total_claim_paisa bigint      NOT NULL DEFAULT 0 CHECK (total_claim_paisa >= 0),
    created_by        uuid        REFERENCES users (id) ON DELETE SET NULL,
    sent_by           uuid        REFERENCES users (id) ON DELETE SET NULL,
    sent_at           timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, return_no)
);
CREATE INDEX idx_retail_purchase_returns_tenant ON retail_purchase_returns (tenant_id, created_at DESC);

ALTER TABLE retail_purchase_returns ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_purchase_returns_tenant_isolation ON retail_purchase_returns
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_purchase_return_lines (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    return_id   uuid        NOT NULL REFERENCES retail_purchase_returns (id) ON DELETE CASCADE,
    product_id  uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    batch_id    uuid        REFERENCES stock_batches (id) ON DELETE SET NULL,
    qty         numeric(14,3) NOT NULL CHECK (qty > 0),
    cost_paisa  bigint      NOT NULL DEFAULT 0 CHECK (cost_paisa >= 0),
    claim_paisa bigint      NOT NULL DEFAULT 0 CHECK (claim_paisa >= 0),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_purchase_return_lines_tenant ON retail_purchase_return_lines (tenant_id);
CREATE INDEX idx_retail_purchase_return_lines_return ON retail_purchase_return_lines (return_id);

ALTER TABLE retail_purchase_return_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_purchase_return_lines_tenant_isolation ON retail_purchase_return_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_purchase_returns, retail_purchase_return_lines
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (59, 'Retail purchase returns / RTV (Wave 1 d3): retail_purchase_returns (per-tenant return_no, draft|sent, nullable supplier_id FK + supplier_name snapshot, total_claim_paisa) + retail_purchase_return_lines (product, nullable batch, qty, cost per base unit, claim) — RLS tenant-isolated')
ON CONFLICT (version) DO NOTHING;
