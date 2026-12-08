-- ============================================================================
-- AsanTech POS — 207: Cash short/extra hits the books (owner order
-- Dec 8, 2026 ~18:01 PKT: "Ye record hona chahye yrr hit krna chahye")
-- ============================================================================
-- Until now a Day Close / Cash Drawer Note variance (counted −
-- expected) was only displayed and stored on retail_cash_counts: a
-- short drawer reduced no profit, created no expense, and an extra
-- drawer created no income. From this migration the variance HITS:
--
--   * SHORT  -> an active "Cash Shortage" expense row (system
--     category, account 5060 seeded lazily by ensureChartOfAccounts),
--     journaled Dr Cash Shortage / Cr Cash like every expense. It
--     shows in the Expenses list/report, A-01 by category, Month
--     Close expenses and the dashboard expense total — profit drops
--     by exactly the short amount.
--   * EXTRA  -> a retail_manual_profits row with source "Cash Extra"
--     (the A-01 "Add: Manual profits" line), journaled Dr Cash /
--     Cr Other Income (4040). Profit rises by exactly the extra.
--   * Balanced -> no entry.
--
-- Both entry kinds carry source_cash_count_id, the link back to the
-- count that created them. A re-save/edit of the same counter/day/
-- branch count UPDATES that one entry (flip short<->extra flips the
-- head; balanced removes it) — never a second hit. The partial
-- unique indexes are the database's word for "one live hit per
-- count". Expected-cash sums exclude linked rows
-- (source_cash_count_id IS NULL) so the shortage expense never
-- feeds back into the same day's expected cash on re-save.
--
-- retail_manual_profits also gains journal_entry_id so a Cash Extra
-- journal can be reversed when the count is edited away; hand-entered
-- manual profits leave it NULL (they never journal, as before).
-- ============================================================================

ALTER TABLE expenses
    ADD COLUMN IF NOT EXISTS source_cash_count_id uuid
        REFERENCES retail_cash_counts (id) ON DELETE SET NULL;

ALTER TABLE retail_manual_profits
    ADD COLUMN IF NOT EXISTS source_cash_count_id uuid
        REFERENCES retail_cash_counts (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid
        REFERENCES journal_entries (id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_expenses_source_cash_count
    ON expenses (source_cash_count_id)
    WHERE source_cash_count_id IS NOT NULL AND status = 'active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_manual_profits_source_cash_count
    ON retail_manual_profits (source_cash_count_id)
    WHERE source_cash_count_id IS NOT NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (207, 'Cash short/extra hits the books (owner Dec 8): expenses.source_cash_count_id + retail_manual_profits.source_cash_count_id/journal_entry_id with partial unique indexes — a Day Close variance auto-creates one linked Cash Shortage expense (short) or Cash Extra manual-profit income (extra), updated in place on re-save, never double-hit; expected-cash sums exclude linked rows.')
ON CONFLICT (version) DO NOTHING;
