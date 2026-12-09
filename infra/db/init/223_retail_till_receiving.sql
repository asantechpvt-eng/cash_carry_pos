-- ============================================================================
-- AsanTech POS — 223: Till Receiving (owner Dec 10, 2026 ~01:22)
-- ============================================================================
-- Owner: "Expense m try kia tha add kr k but to effect ni krta wo to apny
-- khud kaha tha k till counter sy alg hai owner k liye" — expense must hit
-- the till, and money that arrives at the counter without a bill or khata
-- (owner cash in, misc receiving) must be recordable at the till and raise
-- the drawer's expected cash.
--
-- Receiving rides the existing retail_cash_movements chain as a new kind
-- 'receiving' (branch + counter + business_date already on the table, and
-- journal_entry_id already links its journal: Dr Cash 1000 / Cr Other
-- Income 4040). No new table, no double feature: Day Close / My Today /
-- drawer expected add it, Account Transactions + Account Heads read the
-- same journal, so every surface shows the same value.
-- ============================================================================

ALTER TABLE retail_cash_movements
    DROP CONSTRAINT IF EXISTS retail_cash_movements_kind_check;
ALTER TABLE retail_cash_movements
    ADD CONSTRAINT retail_cash_movements_kind_check
    CHECK (kind IN ('safe_drop', 'bank_deposit', 'receiving'));

INSERT INTO _meta.schema_version (version, description)
VALUES (223, 'Till Receiving (owner Dec 10): retail_cash_movements kind receiving — counter cash-in without bill/khata raises drawer expected cash, journals Dr Cash / Cr Other Income')
ON CONFLICT (version) DO NOTHING;

-- Owner Pocket (owner Dec 10 ~01:35): "Agr owner apni pocket sy dy
-- dyta h supplier ko payment to phr wo kasy manage hota h?"
-- Money source on every expense / supplier payment / customer
-- receipt: Counter (drawer) / Bank / Card / Owner Pocket. Owner
-- Pocket settles the payable/expense/khata with drawer + bank
-- untouched; the journal moves Owner's Equity (3000). Owner cash
-- out (counter -> owner pocket) is the reverse movement kind.
ALTER TABLE retail_cash_movements
    DROP CONSTRAINT IF EXISTS retail_cash_movements_kind_check;
ALTER TABLE retail_cash_movements
    ADD CONSTRAINT retail_cash_movements_kind_check
    CHECK (kind IN ('safe_drop', 'bank_deposit', 'receiving', 'owner_cash_out'));

ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_paid_from_check;
ALTER TABLE expenses
    ADD CONSTRAINT expenses_paid_from_check
    CHECK (paid_from IN ('cash', 'bank', 'card', 'owner_pocket'));

ALTER TABLE supplier_transactions
    DROP CONSTRAINT IF EXISTS supplier_transactions_payment_method_check;
ALTER TABLE supplier_transactions
    ADD CONSTRAINT supplier_transactions_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'bank_transfer', 'cheque', 'jazzcash', 'easypaisa', 'owner_pocket'));

ALTER TABLE credit_transactions
    DROP CONSTRAINT IF EXISTS credit_transactions_payment_method_check;
ALTER TABLE credit_transactions
    ADD CONSTRAINT credit_transactions_payment_method_check
    CHECK (payment_method IN ('cash', 'card', 'bank_transfer', 'cheque', 'jazzcash', 'easypaisa', 'owner_pocket'));
