-- ============================================================================
-- AsanTech POS — 142: Retail Manual Profits (Phase 5, Xona parity)
-- ============================================================================
-- retail_manual_profits records hand-entered profit the till did not
-- capture (a side sale, a cash adjustment the owner counts as profit).
-- It is deliberately NOT derived from sales and never touches the
-- journal or the sales totals: it is the owner's own record, listed
-- with totals on /retail/reports alongside the sales reports. No
-- existing table or tenant_settings column fits a dated, auditable
-- list, so this minimal table was unavoidable (Phase 5 notes).
--
-- A row is append-only in practice: the API offers list + create
-- only — no edit, no delete — so the record the owner entered stays
-- exactly as entered.
-- ============================================================================

CREATE TABLE retail_manual_profits (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id           uuid        REFERENCES branches (id) ON DELETE SET NULL,
    profit_date         date        NOT NULL,
    source              text        NOT NULL CHECK (char_length(source) BETWEEN 1 AND 120),
    note                text        CHECK (note IS NULL OR char_length(note) <= 500),
    amount_paisa        bigint      NOT NULL CHECK (amount_paisa > 0),
    created_by          uuid        REFERENCES users (id) ON DELETE SET NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_retail_manual_profits_tenant ON retail_manual_profits (tenant_id);
CREATE INDEX idx_retail_manual_profits_date ON retail_manual_profits (tenant_id, profit_date);

ALTER TABLE retail_manual_profits ENABLE ROW LEVEL SECURITY;
CREATE POLICY retail_manual_profits_tenant_isolation ON retail_manual_profits
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON retail_manual_profits TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (142, 'Retail Manual Profits (Phase 5): retail_manual_profits (profit_date, source, note, amount_paisa, created_by) — append-only hand-entered profit list for /retail/reports')
ON CONFLICT (version) DO NOTHING;
