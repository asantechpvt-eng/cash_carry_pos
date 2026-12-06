-- ============================================================================
-- AsanTech POS — 057: Retail stock counts + adjustment ledger (Wave 1, c4)
-- ============================================================================
-- retail_stock_counts       — a count session (full|cycle) at a stock
--                             location; blind snapshot hides expected
--                             quantities until finalize (setting below).
-- retail_stock_count_lines  — one line per counted batch (or a pooled
--                             product line with batch_id NULL) with the
--                             expected snapshot taken at count start,
--                             the counted qty, and the variance.
-- retail_stock_adjustments  — the permanent adjustment ledger: every
--                             stock correction (count variance, damage,
--                             expiry, theft, correction, other) lands
--                             here with a reason code and who did it.
--
-- Setting: tenant_settings.retail_blind_counts_enabled (default false).
-- ============================================================================

CREATE TABLE retail_stock_counts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    location_id   uuid        REFERENCES stock_locations (id) ON DELETE SET NULL,
    count_type    text        NOT NULL DEFAULT 'full' CHECK (count_type IN ('full', 'cycle')),
    blind         boolean     NOT NULL DEFAULT false,
    status        text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'finalized')),
    created_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    finalized_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    finalized_at  timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_stock_counts_tenant ON retail_stock_counts (tenant_id, created_at DESC);

ALTER TABLE retail_stock_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_stock_counts_tenant_isolation ON retail_stock_counts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_stock_count_lines (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    count_id     uuid        NOT NULL REFERENCES retail_stock_counts (id) ON DELETE CASCADE,
    product_id   uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    batch_id     uuid        REFERENCES stock_batches (id) ON DELETE SET NULL,
    expected_qty numeric(14,3) NOT NULL DEFAULT 0,
    counted_qty  numeric(14,3),
    variance_qty numeric(14,3),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_stock_count_lines_tenant ON retail_stock_count_lines (tenant_id);
CREATE INDEX idx_retail_stock_count_lines_count ON retail_stock_count_lines (count_id);
CREATE UNIQUE INDEX uq_retail_stock_count_lines_count_product_batch
    ON retail_stock_count_lines (count_id, product_id, COALESCE(batch_id, '00000000-0000-0000-0000-000000000000'::uuid));

ALTER TABLE retail_stock_count_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_stock_count_lines_tenant_isolation ON retail_stock_count_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE retail_stock_adjustments (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id   uuid        NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    batch_id     uuid        REFERENCES stock_batches (id) ON DELETE SET NULL,
    location_id  uuid        REFERENCES stock_locations (id) ON DELETE SET NULL,
    count_id     uuid        REFERENCES retail_stock_counts (id) ON DELETE SET NULL,
    qty_delta    numeric(14,3) NOT NULL CHECK (qty_delta <> 0),
    reason_code  text        NOT NULL CHECK (reason_code IN ('damage', 'expiry', 'theft', 'correction', 'count_variance', 'other')),
    note         text,
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    approved_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_stock_adjustments_tenant ON retail_stock_adjustments (tenant_id, created_at DESC);
CREATE INDEX idx_retail_stock_adjustments_product ON retail_stock_adjustments (tenant_id, product_id);

ALTER TABLE retail_stock_adjustments ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_stock_adjustments_tenant_isolation ON retail_stock_adjustments
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_blind_counts_enabled boolean NOT NULL DEFAULT false;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_stock_counts, retail_stock_count_lines, retail_stock_adjustments
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (57, 'Retail stock counts + adjustment ledger (Wave 1 c4): retail_stock_counts (full|cycle, blind, draft|finalized), retail_stock_count_lines (expected snapshot, counted, variance), retail_stock_adjustments (reason damage|expiry|theft|correction|count_variance|other) + tenant_settings.retail_blind_counts_enabled default false')
ON CONFLICT (version) DO NOTHING;
