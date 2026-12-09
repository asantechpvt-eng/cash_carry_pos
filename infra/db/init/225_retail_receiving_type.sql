-- ============================================================================
-- AsanTech POS — 225: Receiving Type (owner Dec 10, 2026 ~03:45)
-- ============================================================================
-- Owner (My Today screenshot): "My today m receiving kis chez type uski
-- kya wo select krny option hona chahye tha ka nai?" — a till receiving
-- must say WHAT it is for. The receiving popup now selects a type/head
-- (income heads + Owner Capital + a new head made right there, the same
-- sense as the Expense head), and the journal credits THAT head instead
-- of always Other Income, so My Today, ACC Day Close, Account
-- Transactions, Account Heads and the reports all name the same type
-- with the same value. Owner Capital receiving credits Owner's Equity
-- (3000) — owner cash in is capital, not income.
--
-- account_head_id links the movement to its type head. NULL on rows
-- recorded before this migration (they journalled to Other Income and
-- read as "Other Income" everywhere).
-- ============================================================================

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS account_head_id uuid
    REFERENCES accounts(id) ON DELETE SET NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (225, 'Receiving Type (owner Dec 10): retail_cash_movements.account_head_id — till receiving selects its type/head (income heads + Owner Capital + new head), journal credits that head, type named in My Today/ACC Day Close/Account Transactions/reports')
ON CONFLICT (version) DO NOTHING;
