-- ============================================================================
-- AsanTech POS — 062: Retail blind cash handling (Wave 2, k3)
-- ============================================================================
-- retail_cash_counts records one counter's cash count for one
-- business date. The blind flow (setting below) is:
--   * the cashier may record an opening float for the counter/day;
--   * at close the cashier enters the counted cash WITHOUT seeing the
--     expected cash/card figures for that counter;
--   * on submit the server snapshots expected_cash_paisa (the day's
--     pure cash sales for that counter + the recorded float) and the
--     variance (counted − expected) onto the row, and only then are
--     the figures revealed in the response / count list.
-- A row with counted_cash_paisa NULL is a float-only record (opening
-- float entered, close not yet submitted). variance_paisa is NULL
-- until a counted amount exists.
--
-- Setting: tenant_settings.retail_blind_close_enabled (default
-- FALSE). When off, the day-close screen keeps its current open
-- behaviour and no cash-count entry is offered.
-- ============================================================================

CREATE TABLE retail_cash_counts (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id           uuid        REFERENCES branches (id) ON DELETE SET NULL,
    counter_no          integer     NOT NULL DEFAULT 1 CHECK (counter_no > 0),
    business_date       date        NOT NULL,
    float_paisa         bigint      NOT NULL DEFAULT 0 CHECK (float_paisa >= 0),
    counted_cash_paisa  bigint      CHECK (counted_cash_paisa IS NULL OR counted_cash_paisa >= 0),
    expected_cash_paisa bigint      CHECK (expected_cash_paisa IS NULL OR expected_cash_paisa >= 0),
    variance_paisa      bigint,
    counted_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    note                text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_cash_counts_tenant ON retail_cash_counts (tenant_id);
CREATE INDEX idx_retail_cash_counts_day ON retail_cash_counts (tenant_id, business_date, counter_no);

ALTER TABLE retail_cash_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_cash_counts_tenant_isolation ON retail_cash_counts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_blind_close_enabled boolean NOT NULL DEFAULT false;

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_cash_counts TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (62, 'Retail blind cash handling (Wave 2 k3): retail_cash_counts (counter, business_date, float, counted, expected snapshot, variance) + tenant_settings.retail_blind_close_enabled default false')
ON CONFLICT (version) DO NOTHING;
