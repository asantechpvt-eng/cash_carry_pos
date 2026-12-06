-- ============================================================================
-- 183 — Retail Data Reset + Month Closing (owner order Nov 29, 2026:
-- "data reset krny ka optin b add kro setttig m" + "month closing ka b").
-- ============================================================================
-- Two Settings cards, owner-only + PIN-gated at the API layer:
--
--   * Data Reset — category-wise wipe of TRANSACTIONAL data only
--     (sales/returns, khata, supplier ledgers, GRNs, stock,
--     expenses, cash counts, loyalty, held receipts) for a date
--     range or all time. Master data (products, customers,
--     suppliers, users, settings, branches, departments, banks,
--     recipes) is NEVER touched. Before any delete, the affected
--     rows are snapshotted into retail_data_reset_snapshots so the
--     LAST reset can be restored from the same card.
--
--   * Month Closing — retail_closed_months records a closed
--     year-month (with the frozen monthly summary). The sale / GRN /
--     expense / return create paths refuse anything dated inside a
--     closed month ("Month is closed"). Reopen is owner + PIN and
--     audit-logged (the row is kept, reopened_at stamped, so the
--     close history survives).
--
-- Both tables are RLS tenant-isolated exactly like retail_grns (038).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Closed months — one row per (tenant, month); reopened rows stay as
-- history (reopened_at NOT NULL = currently open again). The partial
-- unique index below enforces "at most one ACTIVE close per month".
-- ----------------------------------------------------------------------------
CREATE TABLE retail_closed_months (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    month        text        NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
    summary      jsonb       NOT NULL DEFAULT '{}'::jsonb,
    closed_by    uuid        REFERENCES users (id) ON DELETE SET NULL,
    closed_at    timestamptz NOT NULL DEFAULT now(),
    reopened_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    reopened_at  timestamptz
);
CREATE UNIQUE INDEX uq_retail_closed_months_active
    ON retail_closed_months (tenant_id, month)
    WHERE reopened_at IS NULL;
CREATE INDEX idx_retail_closed_months_tenant
    ON retail_closed_months (tenant_id, month DESC);

ALTER TABLE retail_closed_months ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_closed_months_tenant_isolation ON retail_closed_months
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Data-reset snapshots — the full pre-reset copy of every deleted
-- row (payload: { table_name: [row, ...], stock_batches_qty:
-- [{id, qty_on_hand}, ...] }). Only the LATEST unrestored snapshot
-- is restorable from the UI; older rows stay as history. payload is
-- tenant data, so the table carries the same RLS as everything else.
-- ----------------------------------------------------------------------------
CREATE TABLE retail_data_reset_snapshots (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    created_by   uuid        REFERENCES users (id) ON DELETE SET NULL,
    categories   jsonb       NOT NULL DEFAULT '[]'::jsonb,
    scope        jsonb       NOT NULL DEFAULT '{}'::jsonb,
    counts       jsonb       NOT NULL DEFAULT '{}'::jsonb,
    payload      jsonb       NOT NULL DEFAULT '{}'::jsonb,
    restored_by  uuid        REFERENCES users (id) ON DELETE SET NULL,
    restored_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_data_reset_snapshots_tenant
    ON retail_data_reset_snapshots (tenant_id, created_at DESC);

ALTER TABLE retail_data_reset_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_data_reset_snapshots_tenant_isolation ON retail_data_reset_snapshots
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
  retail_closed_months, retail_data_reset_snapshots
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (183, 'Retail Data Reset + Month Closing (owner order Nov 29): retail_closed_months (month YYYY-MM, frozen summary jsonb, closed_by/at, reopened_by/at history, one active close per month) + retail_data_reset_snapshots (pre-reset payload jsonb of every deleted row + stock batch quantities, categories/scope/counts, restored_by/at) — RLS tenant-isolated; enforcement + reset logic in lib/retail-month-close-store.ts and lib/retail-data-reset-store.ts')
ON CONFLICT (version) DO NOTHING;
