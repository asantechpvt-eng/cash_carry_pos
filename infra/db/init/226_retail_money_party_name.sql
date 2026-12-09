-- ============================================================================
-- AsanTech POS — 226: Money party name (owner Dec 10, 2026 ~04:00-04:01)
-- ============================================================================
-- Owner: "Cash withdrawal thk h i think" (Owner Drawings renamed Cash
-- Withdrawal everywhere) + "Popup m name b ay na k kis ny liye" — the
-- Cash Withdrawal popup asks Taken By, Receiving asks Received From
-- (with its type), Expense asks Paid To. The name rides the entry into
-- My Today, Day Close, ACC Day Close, Account Transactions and the
-- reports, so it is always clear kis ne liya / kis se aaya / kis ko diya.
-- ============================================================================

ALTER TABLE retail_cash_movements
    ADD COLUMN IF NOT EXISTS party_name text;

ALTER TABLE expenses
    ADD COLUMN IF NOT EXISTS paid_to text;

INSERT INTO _meta.schema_version (version, description)
VALUES (226, 'Money party name (owner Dec 10): Cash Withdrawal Taken By / Receiving Received From on retail_cash_movements.party_name, Expense Paid To on expenses.paid_to; Owner Drawings renamed Cash Withdrawal')
ON CONFLICT (version) DO NOTHING;
