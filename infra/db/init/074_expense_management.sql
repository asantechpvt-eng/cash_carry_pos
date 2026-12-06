-- ============================================================================
-- AsanTech POS — 074: Complete expense management + recurring templates
-- ============================================================================
-- Builds on 073 (schema v73). (Built as 072 on its branch; renumbered to
-- 074 at promotion — production's 072 is payroll salary types and 073 is
-- the warehouse goods_receipts.bill_no.) Owner order, 21 Oct 2026 ("warehouse ki
-- management ka complete setup banana hai... or sath KKR restaurant
-- all expense management ka setup b banana hai jaha KKR k all expenses
-- ayn gy like flat rent, bijli ka bill, salaries, stock expenses,
-- others expenses etc... or phr us m restaurant owner apna total
-- expenses dakh sky, profit loss sb dakh sky"), design approved the
-- same day (warehouse-expense-management-design.md, Parts B + C).
-- Train 36A (warehouse screen) is a sibling build; this migration
-- carries Train 36B only:
--
--   1. expenses.paid_from — 'cash' | 'bank', DEFAULT 'cash'. Every
--      expense recorded before this migration journaled Dr expense /
--      Cr Cash (lib/expenses.ts, "v1 pays everything from cash"), so
--      'cash' is the TRUTHFUL value for all existing rows. From this
--      migration the write path may also credit the Bank account
--      (chart code 1040, added to DEFAULT_ACCOUNTS in lib/accounting
--      .ts — ensureChartOfAccounts inserts it for existing tenants on
--      their next accounting read, ON CONFLICT DO NOTHING).
--
--   2. expense_recurring_templates — the owner's standing monthly
--      expenses (rent, bijli): category + amount + day-of-month +
--      branch + paid-from. A template is a REMINDER, never a posting:
--      nothing journals from a template directly.
--
--   3. expense_recurring_drafts — one row per (template, month) once
--      that month's draft has been RESOLVED: 'confirmed' (with the
--      expense it created, written through the normal expense path —
--      same table, same journal helper; there is no second expense
--      store) or 'dismissed'. Drafts themselves are VIRTUAL: the
--      Expenses read computes "active template whose day has arrived
--      this month and has no resolution row" — so generation is lazy,
--      idempotent across reads and users, and needs no cron. The
--      UNIQUE (tenant_id, template_id, month) is the database's word
--      that a month can only be resolved once.
--
-- The AUTO lines of the design (stock purchases, finalized salaries)
-- are COMPUTED at read time from stock_movements / salary_sheets —
-- deliberately NO tables and NO expense rows for them here, so they
-- can never be double-posted into the journal.
--
-- RLS: tenant isolation policies identical in shape to expenses (010).

ALTER TABLE expenses
    ADD COLUMN IF NOT EXISTS paid_from text NOT NULL DEFAULT 'cash'
    CHECK (paid_from IN ('cash', 'bank'));

CREATE TABLE IF NOT EXISTS expense_recurring_templates (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id    uuid        NOT NULL REFERENCES branches (id) ON DELETE CASCADE,
    category_id  uuid        NOT NULL REFERENCES expense_categories (id),
    amount_paisa integer     NOT NULL CHECK (amount_paisa > 0),
    day_of_month integer     NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
    note         text,
    paid_from    text        NOT NULL DEFAULT 'cash'
                 CHECK (paid_from IN ('cash', 'bank')),
    is_active    boolean     NOT NULL DEFAULT true,
    created_by   uuid        NOT NULL REFERENCES users (id),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_expense_recurring_templates_tenant
    ON expense_recurring_templates (tenant_id, is_active);

ALTER TABLE expense_recurring_templates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS expense_recurring_templates_tenant_isolation ON expense_recurring_templates;
CREATE POLICY expense_recurring_templates_tenant_isolation ON expense_recurring_templates
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS expense_recurring_drafts (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    template_id uuid        NOT NULL REFERENCES expense_recurring_templates (id) ON DELETE CASCADE,
    month       text        NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
    status      text        NOT NULL CHECK (status IN ('confirmed', 'dismissed')),
    expense_id  uuid        REFERENCES expenses (id),
    created_by  uuid        NOT NULL REFERENCES users (id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, template_id, month)
);
CREATE INDEX IF NOT EXISTS idx_expense_recurring_drafts_tenant
    ON expense_recurring_drafts (tenant_id, template_id, month);

ALTER TABLE expense_recurring_drafts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS expense_recurring_drafts_tenant_isolation ON expense_recurring_drafts;
CREATE POLICY expense_recurring_drafts_tenant_isolation ON expense_recurring_drafts
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON
    expense_recurring_templates, expense_recurring_drafts
    TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (74, 'Complete expense management (Train 36B): expenses.paid_from (cash|bank, default cash — the truthful value for every pre-existing row, which all credited Cash); expense_recurring_templates + expense_recurring_drafts for lazy, idempotent monthly recurring-expense drafts (a draft is virtual until confirmed through the normal expense write path or dismissed; UNIQUE (tenant, template, month) resolves a month exactly once). Stock-purchase and salary AUTO lines are computed at read time from stock_movements / salary_sheets — no storage, no expense rows, no double-posting. Companion app changes: Bank account 1040 in DEFAULT_ACCOUNTS, seeded expense categories (Gas, Transport, system Salaries -> 5300, system Stock Purchases -> 1200) in lib/expense-management.ts, /expenses screen, /api/owner-dashboard/pnl live P&L.')
ON CONFLICT (version) DO NOTHING;
