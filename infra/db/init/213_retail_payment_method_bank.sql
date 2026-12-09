-- ============================================================================
-- AsanTech POS — 213: Retail payment method + bank on ledger payments
-- ============================================================================
-- Owner Dec 9, 2026: "Bank sy cash _ nhi horha supplier payment krny sy"
-- (paying a supplier from the bank did not move bank cash) +
-- "Day close proper mange nhi hai" (day close not properly managed).
--
-- Root cause: supplier_transactions (141) and credit_transactions (039)
-- had NO payment-method or bank column. The Record Payment screens let
-- the owner pick "Bank Transfer", but the API stuffed the method into
-- the free-text note ("Payment by Bank Transfer") and nothing else:
-- no bank was named, no journal was posted, and every money surface
-- (A-21 Bank Deposit Summary, A-27 Day Wise Bank Summary, A-23 Daily
-- Cash Position, Day Close expected cash) was method-blind — a bank
-- supplier payment never deducted the bank, a cash supplier payment
-- never deducted the drawer, a bank customer receipt was counted as
-- drawer cash, and a bank-paid expense was subtracted from the drawer.
--
-- This migration adds the missing money facts:
--   * supplier_transactions.payment_method / bank_id / journal_entry_id
--   * credit_transactions.payment_method / bank_id / branch_id /
--     journal_entry_id (branch so money received is branch-scoped in
--     Day Close like every other figure)
--   * retail_cash_movements.journal_entry_id (a drawer bank deposit
--     now journals Dr Bank / Cr Cash) + source_cash_count_id (the
--     deposit recorded as part of a Day Close, so a re-save updates
--     that one deposit instead of double-counting it)
--
-- Backfill: existing payment rows get their method parsed from the
-- "Payment by X" note the old API wrote; a bank_transfer row is
-- assigned the tenant's bank when the tenant has exactly one active
-- bank (the only unambiguous reading — live: MEEZAN). Rows with no
-- parseable method stay NULL = legacy, treated as cash by the drawer
-- figures (what every pre-213 screen assumed).
--
-- Standing rules honoured (same as 001–212): RLS already covers these
-- tables; all money stays integer paisa; additive columns only.
-- ============================================================================

ALTER TABLE supplier_transactions
    ADD COLUMN IF NOT EXISTS payment_method text
        CHECK (payment_method IN ('cash', 'card', 'bank_transfer', 'cheque', 'jazzcash', 'easypaisa')),
    ADD COLUMN IF NOT EXISTS bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid REFERENCES journal_entries (id) ON DELETE SET NULL;

ALTER TABLE credit_transactions
    ADD COLUMN IF NOT EXISTS payment_method text
        CHECK (payment_method IN ('cash', 'card', 'bank_transfer', 'cheque', 'jazzcash', 'easypaisa')),
    ADD COLUMN IF NOT EXISTS bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES branches (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid REFERENCES journal_entries (id) ON DELETE SET NULL;

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid REFERENCES journal_entries (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS source_cash_count_id uuid REFERENCES retail_cash_counts (id) ON DELETE SET NULL;

-- Session open/close (owner Dec 9: "session open close wala b scene
-- bnao float mn opening kr k phr session on ho hr day ka"): the
-- cash-count row IS the day's session for a counter — opened with
-- the opening float (counted NULL = session ON), closed by the Day
-- Close count. These columns record who opened it and when, the
-- opening denomination breakdown, and the close disposition:
-- counted = bank deposit + cash kept as tomorrow's float.
ALTER TABLE retail_cash_counts
    ADD COLUMN IF NOT EXISTS opened_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS opened_at timestamptz,
    ADD COLUMN IF NOT EXISTS closed_at timestamptz,
    ADD COLUMN IF NOT EXISTS opening_denominations_paisa jsonb,
    ADD COLUMN IF NOT EXISTS deposit_paisa bigint NOT NULL DEFAULT 0 CHECK (deposit_paisa >= 0),
    ADD COLUMN IF NOT EXISTS deposit_bank_id uuid REFERENCES retail_banks (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS next_float_paisa bigint CHECK (next_float_paisa IS NULL OR next_float_paisa >= 0);

CREATE INDEX IF NOT EXISTS idx_supplier_transactions_bank
    ON supplier_transactions (tenant_id, bank_id) WHERE bank_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_credit_transactions_bank
    ON credit_transactions (tenant_id, bank_id) WHERE bank_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cash_movements_source_count
    ON retail_cash_movements (source_cash_count_id) WHERE source_cash_count_id IS NOT NULL;

-- Backfill the method from the note the old API wrote
-- ("Payment by Bank Transfer", "Payment by Cash — NET", ...).
UPDATE supplier_transactions SET payment_method = CASE
    WHEN note ILIKE 'Payment by Bank Transfer%' THEN 'bank_transfer'
    WHEN note ILIKE 'Payment by Cash%' THEN 'cash'
    WHEN note ILIKE 'Payment by Card%' THEN 'card'
    WHEN note ILIKE 'Payment by Cheque%' THEN 'cheque'
    WHEN note ILIKE 'Payment by JazzCash%' THEN 'jazzcash'
    WHEN note ILIKE 'Payment by EasyPaisa%' THEN 'easypaisa'
    ELSE payment_method END
 WHERE kind = 'payment' AND payment_method IS NULL;

UPDATE credit_transactions SET payment_method = CASE
    WHEN note ILIKE 'Payment by Bank Transfer%' THEN 'bank_transfer'
    WHEN note ILIKE 'Payment by Cash%' THEN 'cash'
    WHEN note ILIKE 'Payment by Card%' THEN 'card'
    WHEN note ILIKE 'Payment by Cheque%' THEN 'cheque'
    WHEN note ILIKE 'Payment by JazzCash%' THEN 'jazzcash'
    WHEN note ILIKE 'Payment by EasyPaisa%' THEN 'easypaisa'
    ELSE payment_method END
 WHERE kind = 'payment' AND payment_method IS NULL;

-- A bank payment with no bank named belongs to the tenant's only
-- active bank when there is exactly one — never guessed otherwise.
UPDATE supplier_transactions t SET bank_id = b.id
  FROM retail_banks b
 WHERE t.payment_method IN ('bank_transfer', 'cheque')
   AND t.bank_id IS NULL
   AND b.tenant_id = t.tenant_id AND b.is_active = true
   AND (SELECT count(*) FROM retail_banks b2
         WHERE b2.tenant_id = t.tenant_id AND b2.is_active = true) = 1;

UPDATE credit_transactions t SET bank_id = b.id
  FROM retail_banks b
 WHERE t.payment_method IN ('bank_transfer', 'cheque')
   AND t.bank_id IS NULL
   AND b.tenant_id = t.tenant_id AND b.is_active = true
   AND (SELECT count(*) FROM retail_banks b2
         WHERE b2.tenant_id = t.tenant_id AND b2.is_active = true) = 1;

INSERT INTO _meta.schema_version (version, description)
VALUES (213, 'Retail payment method + bank (owner Dec 9): supplier_transactions + credit_transactions gain payment_method/bank_id/journal_entry_id (credit also branch_id), retail_cash_movements gains journal_entry_id + source_cash_count_id; method backfilled from the old Payment-by note, bank assigned when tenant has exactly one active bank')
ON CONFLICT (version) DO NOTHING;
