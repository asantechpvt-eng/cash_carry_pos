-- ============================================================================
-- AsanTech POS — 165: Retail cash truth (Phase 2)
-- ============================================================================
-- 1. retail_cash_movements — the safe-drop / bank-deposit chain.
--    One row per movement of cash out of a till drawer during a
--    business day: a safe drop (cash taken to the safe mid-day) or a
--    bank deposit (cash taken to the bank at close). The chain is
--    enforced by the app, not the schema: expected drawer = float +
--    cash sales − safe drops; a movement larger than the current
--    expected drawer is rejected by the route (400). A bank deposit
--    is the disposition of the COUNTED cash at close, so it is capped
--    the same way and shown on the Z report as counted − deposit =
--    cash retained.
-- 2. tenant_settings columns for the four Phase 2 settings:
--      retail_cash_drawer_enabled — open the cash drawer (QZ raw
--        ESC/POS kick) on a completed cash sale. Default OFF: most
--        shops have no drawer attached, and hardware absence must
--        stay silent, never an error.
--      retail_idle_lock_minutes — lock the till after this many idle
--        minutes. 0 = off (default).
--      retail_count_variance_threshold_paisa — a stock-count finalize
--        whose largest line variance (valued at batch cost) exceeds
--        this needs a supervisor PIN. Default Rs 1,000.
--      retail_default_float_paisa — the float prefilled on the
--        day-close count form. Default 0.
-- 3. audit_log hardening — the Phase-0 placeholder policy
--    (USING (true) WITH CHECK (true)) made the audit trail mutable
--    by the app role. It is replaced by two policies (SELECT + INSERT
--    only, both tenant-scoped) and a BEFORE UPDATE OR DELETE trigger
--    that raises, so no code path — app or owner — can rewrite
--    history. Verified before writing: nothing in the app UPDATEs or
--    DELETEs audit_log, and every read runs inside withTenant (tenant
--    RLS context), including the platform activity reads.
--
-- GRANTs follow the 141/142/153 pattern (SELECT, INSERT, UPDATE,
-- DELETE to pos_app for the app-owned table). schema_version row uses
-- ON CONFLICT DO NOTHING like every other migration.
-- ============================================================================

CREATE TABLE IF NOT EXISTS retail_cash_movements (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id           uuid REFERENCES branches (id) ON DELETE SET NULL,
    counter_no          integer NOT NULL DEFAULT 1 CHECK (counter_no >= 1 AND counter_no <= 999),
    business_date       date NOT NULL,
    kind                text NOT NULL CHECK (kind IN ('safe_drop', 'bank_deposit')),
    amount_paisa        bigint NOT NULL CHECK (amount_paisa > 0),
    created_by          uuid REFERENCES users (id) ON DELETE SET NULL,
    note                text,
    created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_retail_cash_movements_tenant_date
    ON retail_cash_movements (tenant_id, business_date, counter_no);
CREATE INDEX IF NOT EXISTS idx_retail_cash_movements_branch
    ON retail_cash_movements (tenant_id, branch_id, business_date);

ALTER TABLE retail_cash_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_cash_movements_tenant_isolation ON retail_cash_movements;
CREATE POLICY retail_cash_movements_tenant_isolation ON retail_cash_movements
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_cash_movements TO pos_app;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_cash_drawer_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_idle_lock_minutes integer NOT NULL DEFAULT 0 CHECK (retail_idle_lock_minutes >= 0 AND retail_idle_lock_minutes <= 480),
    ADD COLUMN IF NOT EXISTS retail_count_variance_threshold_paisa bigint NOT NULL DEFAULT 100000 CHECK (retail_count_variance_threshold_paisa >= 0),
    ADD COLUMN IF NOT EXISTS retail_default_float_paisa bigint NOT NULL DEFAULT 0 CHECK (retail_default_float_paisa >= 0);

-- ---- audit_log: append-only -----------------------------------------------
DROP POLICY IF EXISTS audit_log_tenant_isolation ON audit_log;
CREATE POLICY audit_log_tenant_isolation_select ON audit_log
    FOR SELECT USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE POLICY audit_log_tenant_isolation_insert ON audit_log
    FOR INSERT WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS audit_log_immutable ON audit_log;
CREATE TRIGGER audit_log_immutable
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

INSERT INTO _meta.schema_version (version, description)
VALUES (165, 'Retail cash truth (Phase 2): retail_cash_movements (safe drops + bank deposits), cash settings columns (drawer kick, idle lock, count variance threshold, default float), audit_log append-only (SELECT+INSERT policies + immutable trigger)')
ON CONFLICT (version) DO NOTHING;
