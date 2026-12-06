-- ============================================================================
-- AsanTech POS — 010: Accounting + FBR (Phase 9, module M13)
-- ============================================================================
-- Builds on 001–009. Accounting-lite, but CORRECT: a real double-entry
-- journal in integer paisa, where every figure reconciles back to the
-- canonical report definitions (lib/reports.ts) — the books are POSTED
-- FROM the reports' own numbers, never recomputed a second way
-- (Guarantee #2). NOSH had a P&L/journal whose numbers never had to
-- agree with its sales reports; here disagreement is impossible by
-- construction and asserted by the test suite.
--
--   accounts            — chart of accounts per tenant. System accounts
--                         are seeded lazily by the app (lib/accounting.ts
--                         ensureChartOfAccounts) with stable codes; the
--                         journal references accounts by id, reports group
--                         by code.
--   journal_entries     — one balanced double-entry per business event.
--                         source: sale_day (the daily posting of a branch's
--                         sales/tax/COGS/rider fees), expense, khata,
--                         manual, reversal (mirrors a previous entry via
--                         reverses_entry_id — entries are NEVER edited or
--                         deleted, only reversed).
--   journal_lines       — debit XOR credit per line (DB CHECK); the
--                         entry-level balance (Σdebit = Σcredit, ≥2 lines)
--                         is enforced by a DEFERRED constraint trigger, so
--                         an unbalanced entry cannot commit, ever.
--   expense_categories  — tenant-facing categories, each mapped to an
--                         expense account in the chart.
--   expenses            — a money-out record; creating one journals
--                         Dr Expense / Cr Cash immediately. Editing the
--                         amount/date reverses the old entry and posts a
--                         new one; voiding reverses it. The row and its
--                         journal trail are never deleted.
--   accounting_periods  — a closed month (tenant-wide when branch_id IS
--                         NULL, else one branch). Closing freezes a P&L
--                         snapshot; afterwards any posting INTO that month
--                         is refused (PERIOD_CLOSED) — see lib/accounting.ts
--                         assertPeriodOpen().
--   khata_entries       — the customer credit ledger (udhaar): 'due'
--                         (customer owes more) / 'payment' (wasooli).
--                         Balance per customer = Σdue − Σpayment, computed,
--                         never stored. Order-linked dues are written by
--                         the pay chokepoint when a payment uses a
--                         credit-flagged method (payment_methods.is_credit).
--   fbr_settings        — per-branch FBR integration config. Guarantee
--                         #11: enabled requires a POS ID and the tenant's
--                         NTN (enforced in the settings API); mode is
--                         'test' (simulator, no network) or 'live'.
--                         api_token is a credential: stored here, NEVER
--                         returned by any API (reads expose has_token).
--   fbr_counters        — the fiscal invoice sequence per branch (like
--                         order_counters, but continuous across days:
--                         FBR invoice numbers must not gap or repeat).
--   orders.fbr_*        — the fiscal truth of a paid order: invoice
--                         number, QR payload (stored text; the QR image
--                         is rendered from it at read time), submission
--                         status ('test' | 'live' | 'failed') and the
--                         adapter's response. A failed submission NEVER
--                         blocks the sale — it is stamped on the order
--                         and retried from the board.
--   tenant_settings.ntn / strn — the seller's tax identities, printed
--                         on receipts and embedded in the FBR QR payload.
--
-- Standing rules honoured (same as 001–009): tenant_id + hardened RLS on
-- every table, all money integer paisa, pos_app gets plain CRUD grants.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Chart of accounts
-- ----------------------------------------------------------------------------
CREATE TABLE accounts (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    code       text        NOT NULL,
    name       text        NOT NULL,
    type       text        NOT NULL
               CHECK (type IN ('asset', 'liability', 'income', 'expense', 'equity')),
    is_system  boolean     NOT NULL DEFAULT false,
    is_contra  boolean     NOT NULL DEFAULT false,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, code)
);
CREATE INDEX idx_accounts_tenant ON accounts (tenant_id, type, code);

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY accounts_tenant_isolation ON accounts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Journal — entries + lines. Balance is a DATABASE invariant: the
-- deferred constraint trigger below inspects the whole entry at commit
-- time, after all its lines exist, and refuses the transaction if the
-- entry is short of two lines or its debits ≠ its credits.
-- ----------------------------------------------------------------------------
CREATE TABLE journal_entries (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id         uuid        REFERENCES branches (id) ON DELETE CASCADE,
    entry_date        date        NOT NULL,
    trading_day       date,
    source            text        NOT NULL
                      CHECK (source IN ('sale_day', 'expense', 'settlement',
                                        'cogs', 'manual', 'khata', 'reversal')),
    source_ref        text,
    memo              text,
    reverses_entry_id uuid        REFERENCES journal_entries (id),
    posted_by         uuid        NOT NULL REFERENCES users (id),
    created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_journal_entries_tenant_date
    ON journal_entries (tenant_id, entry_date DESC);
CREATE INDEX idx_journal_entries_source_ref
    ON journal_entries (tenant_id, source, source_ref);
CREATE INDEX idx_journal_entries_reverses
    ON journal_entries (reverses_entry_id) WHERE reverses_entry_id IS NOT NULL;

ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY journal_entries_tenant_isolation ON journal_entries
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE journal_lines (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid    NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    entry_id     uuid    NOT NULL REFERENCES journal_entries (id) ON DELETE CASCADE,
    account_id   uuid    NOT NULL REFERENCES accounts (id),
    debit_paisa  integer NOT NULL DEFAULT 0 CHECK (debit_paisa >= 0),
    credit_paisa integer NOT NULL DEFAULT 0 CHECK (credit_paisa >= 0),
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((debit_paisa > 0 AND credit_paisa = 0)
        OR (credit_paisa > 0 AND debit_paisa = 0))
);
CREATE INDEX idx_journal_lines_entry ON journal_lines (entry_id);
CREATE INDEX idx_journal_lines_account ON journal_lines (tenant_id, account_id);

ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY journal_lines_tenant_isolation ON journal_lines
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE OR REPLACE FUNCTION check_journal_entry_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    eid uuid := COALESCE(NEW.entry_id, OLD.entry_id);
    n   integer;
    dr  bigint;
    cr  bigint;
BEGIN
    SELECT count(*), COALESCE(sum(debit_paisa), 0), COALESCE(sum(credit_paisa), 0)
      INTO n, dr, cr
      FROM journal_lines WHERE entry_id = eid;
    IF n < 2 THEN
        RAISE EXCEPTION 'journal entry % has fewer than 2 lines', eid
            USING ERRCODE = 'check_violation';
    END IF;
    IF dr <> cr THEN
        RAISE EXCEPTION 'journal entry % is unbalanced: debits % <> credits %', eid, dr, cr
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER journal_lines_balance
    AFTER INSERT OR UPDATE OR DELETE ON journal_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_journal_entry_balanced();

-- ----------------------------------------------------------------------------
-- Expense categories + expenses
-- ----------------------------------------------------------------------------
CREATE TABLE expense_categories (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    name       text        NOT NULL,
    account_id uuid        NOT NULL REFERENCES accounts (id),
    is_system  boolean     NOT NULL DEFAULT false,
    is_active  boolean     NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, name)
);
CREATE INDEX idx_expense_categories_tenant ON expense_categories (tenant_id, is_active, name);

ALTER TABLE expense_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY expense_categories_tenant_isolation ON expense_categories
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE expenses (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id       uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id       uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    category_id     uuid        NOT NULL REFERENCES expense_categories (id),
    account_id      uuid        NOT NULL REFERENCES accounts (id),
    amount_paisa    integer     NOT NULL CHECK (amount_paisa > 0),
    expense_date    date        NOT NULL,
    note            text,
    status          text        NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'voided')),
    journal_entry_id uuid       REFERENCES journal_entries (id),
    created_by      uuid        NOT NULL REFERENCES users (id),
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_expenses_tenant_date ON expenses (tenant_id, expense_date DESC);
CREATE INDEX idx_expenses_branch ON expenses (tenant_id, branch_id, expense_date DESC);

ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY expenses_tenant_isolation ON expenses
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Accounting periods — a row exists only once a month is CLOSED.
-- branch_id NULL = the whole tenant is closed for that month.
-- ----------------------------------------------------------------------------
CREATE TABLE accounting_periods (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        REFERENCES branches (id) ON DELETE CASCADE,
    period     text        NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
    snapshot   jsonb       NOT NULL DEFAULT '{}'::jsonb,
    closed_by  uuid        NOT NULL REFERENCES users (id),
    closed_at  timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_accounting_periods_scope
    ON accounting_periods (tenant_id, (COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)), period);
CREATE INDEX idx_accounting_periods_tenant ON accounting_periods (tenant_id, period DESC);

ALTER TABLE accounting_periods ENABLE ROW LEVEL SECURITY;
CREATE POLICY accounting_periods_tenant_isolation ON accounting_periods
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ----------------------------------------------------------------------------
-- Khata — the customer credit ledger. Order-linked 'due' rows are
-- written inside the pay transaction by the chokepoint (pay route /
-- offline apply); manual rows come from the customer screen and journal
-- immediately (due: Dr Khata Receivable / Cr Other Income; wasooli:
-- Dr Cash / Cr Khata Receivable).
-- ----------------------------------------------------------------------------
CREATE TABLE khata_entries (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id        uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    customer_id      uuid        NOT NULL REFERENCES customers (id) ON DELETE CASCADE,
    kind             text        NOT NULL CHECK (kind IN ('due', 'payment')),
    amount_paisa     integer     NOT NULL CHECK (amount_paisa > 0),
    note             text,
    order_id         uuid        REFERENCES orders (id) ON DELETE SET NULL,
    journal_entry_id uuid        REFERENCES journal_entries (id),
    created_by       uuid        NOT NULL REFERENCES users (id),
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_khata_entries_customer ON khata_entries (tenant_id, customer_id, created_at);
CREATE INDEX idx_khata_entries_order ON khata_entries (order_id) WHERE order_id IS NOT NULL;

ALTER TABLE khata_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY khata_entries_tenant_isolation ON khata_entries
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- A payment method can be the house credit ("Khata / Udhaar") method:
-- paying with it books the sale against the customer's khata instead of
-- money in hand, so the pay chokepoint requires a customer on the order.
ALTER TABLE payment_methods
    ADD COLUMN is_credit boolean NOT NULL DEFAULT false;

-- ----------------------------------------------------------------------------
-- FBR — per-branch settings, the fiscal sequence, the seller identity,
-- and the per-order fiscal record.
-- ----------------------------------------------------------------------------
CREATE TABLE fbr_settings (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id  uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id  uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    enabled    boolean     NOT NULL DEFAULT false,
    mode       text        NOT NULL DEFAULT 'test' CHECK (mode IN ('test', 'live')),
    pos_id     text,
    api_url    text,
    api_token  text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, branch_id)
);
CREATE INDEX idx_fbr_settings_tenant ON fbr_settings (tenant_id);

ALTER TABLE fbr_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY fbr_settings_tenant_isolation ON fbr_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE fbr_counters (
    tenant_id   uuid    NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id   uuid    NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    last_number integer NOT NULL DEFAULT 0 CHECK (last_number >= 0),
    PRIMARY KEY (tenant_id, branch_id)
);

ALTER TABLE fbr_counters ENABLE ROW LEVEL SECURITY;
CREATE POLICY fbr_counters_tenant_isolation ON fbr_counters
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE tenant_settings
    ADD COLUMN ntn  text,
    ADD COLUMN strn text;

ALTER TABLE orders
    ADD COLUMN fbr_invoice_no text,
    ADD COLUMN fbr_qr_payload text,
    ADD COLUMN fbr_status     text
        CHECK (fbr_status IS NULL OR fbr_status IN ('test', 'live', 'failed')),
    ADD COLUMN fbr_response   jsonb,
    ADD COLUMN fbr_error      text;
CREATE INDEX idx_orders_fbr_invoice
    ON orders (tenant_id, branch_id, fbr_invoice_no)
    WHERE fbr_invoice_no IS NOT NULL;

-- ----------------------------------------------------------------------------
-- Grants — pos_app CRUD on all Phase 9 tables (RLS still applies).
-- ----------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON
  accounts, journal_entries, journal_lines,
  expense_categories, expenses, accounting_periods,
  khata_entries, fbr_settings, fbr_counters
TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (10, 'Phase 9: accounting (chart, double-entry journal, expenses, periods, khata) + FBR (settings, fiscal sequence, per-order invoice record) (M13)')
ON CONFLICT (version) DO NOTHING;
