-- ============================================================================
-- AsanTech POS — 219: Expense paid by Card / Bank (owner Dec 9, 2026)
-- ============================================================================
-- Owner: Add Expense was too basic — cash only, default category.
-- An expense can now be paid by Cash, Card (the separate Card
-- Bank) or Bank Transfer (a chosen bank), under an expense head
-- created in Account Heads and selected in Expenses. The bank the
-- money left is stored on the row so A-21, bank balances, Day
-- Close and every report mention the expense clearly.
-- ============================================================================

ALTER TABLE expenses
    ADD COLUMN IF NOT EXISTS bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL;

ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_paid_from_check;
ALTER TABLE expenses
    ADD CONSTRAINT expenses_paid_from_check
    CHECK (paid_from IN ('cash', 'bank', 'card'));

INSERT INTO _meta.schema_version (version, description)
VALUES (219, 'Expense paid by Cash/Card/Bank Transfer (owner Dec 9): expenses.bank_id + paid_from card allowed; expense head selected in Expenses, journal + A-21 + bank balances mention it')
ON CONFLICT (version) DO NOTHING;
