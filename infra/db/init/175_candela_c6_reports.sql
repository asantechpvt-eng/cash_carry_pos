-- ============================================================================
-- 175 — Candela C6: bank master + bank capture on sales and deposits.
-- ============================================================================
-- The A-suite card/bank reports (A-22 day-wise card by bank, A-26
-- card by bank, A-27 day-wise bank summary) need a bank recorded
-- against the money — and no bank was recorded anywhere: a card
-- sale carried only payment_method='card', a bank-transfer sale
-- only payment_method='bank_transfer', a split sale not even its
-- legs, and a bank deposit only kind='bank_deposit' + a free-text
-- note. No per-bank report can be built from that, so C6 records
-- the bank at the point the money moves:
--
--   * retail_banks — the bank master (name unique per tenant,
--     case-insensitive; optional account number). Managed from
--     Retail Settings; the counter picks from it (+ New inline).
--   * retail_sales.payment_bank_id — the bank a single-method card
--     or bank-transfer payment went to (NULL = unassigned: sales
--     from before this migration, and sales made while the tenant
--     has no banks defined — never backfilled, never guessed).
--   * retail_sales.split_legs — the two split legs as JSONB
--     [{method, amount_paisa, payment_bank_id?}] so a split card
--     leg is attributable to its bank. Split legs were never stored
--     before (CounterApp: "the server stores no split_paisa").
--   * retail_cash_movements.bank_id — the bank receiving a bank
--     deposit (safe drops: NULL).
--
-- Existing rows all read NULL — no money changes, no CHECK to
-- widen (a NULL bank is always allowed; the checkout UI, not the
-- DB, asks the cashier to pick a bank when the tenant has banks).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Bank master.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS retail_banks (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name        text NOT NULL CHECK (char_length(btrim(name)) > 0),
    account_no  text,
    is_active   boolean NOT NULL DEFAULT true,
    created_by  uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_retail_banks_tenant_name
    ON retail_banks (tenant_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_retail_banks_tenant
    ON retail_banks (tenant_id, is_active, name);
ALTER TABLE retail_banks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_banks_tenant_isolation ON retail_banks;
CREATE POLICY retail_banks_tenant_isolation ON retail_banks
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_banks TO pos_app;

-- ----------------------------------------------------------------------------
-- Bank capture on sales + deposits.
-- ----------------------------------------------------------------------------
ALTER TABLE retail_sales
    ADD COLUMN IF NOT EXISTS payment_bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS split_legs jsonb;
CREATE INDEX IF NOT EXISTS idx_retail_sales_payment_bank
    ON retail_sales (tenant_id, payment_bank_id);

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_cash_movements_bank
    ON retail_cash_movements (tenant_id, bank_id, business_date);

INSERT INTO _meta.schema_version (version, description)
VALUES (175, 'Candela C6 bank capture: retail_banks master + retail_sales.payment_bank_id + retail_sales.split_legs (JSONB, two legs) + retail_cash_movements.bank_id — card/bank-transfer sales and bank deposits now record their bank for the A-22/A-26/A-27 reports')
ON CONFLICT (version) DO NOTHING;
