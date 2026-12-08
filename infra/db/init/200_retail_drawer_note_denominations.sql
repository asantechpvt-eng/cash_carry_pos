-- ============================================================================
-- 200 — Cash drawer note: denomination breakdown on cash counts.
-- ============================================================================
-- The day-close Cash Drawer Note (owner Dec 8 ~05:17: "din ke end
-- par kitna cash hona chahiye vs kitna hai, farq ek nazar mein
-- dikhe") counts the drawer by notes/coins: the cashier enters how
-- many Rs 5,000 / 1,000 / 500 / 100 / 50 / 20 / 10 notes and Rs 5 /
-- 2 / 1 coins are in the drawer, and the counted total is the sum.
-- That breakdown is part of the audit trail (who counted, when,
-- and in what notes) — so it is stored on the count row itself,
-- next to counted_cash_paisa / expected_cash_paisa / variance.
--
--   denominations_paisa jsonb NULL — {"500000": 2, "100000": 5, ...}
--   (denomination in paisa -> count). NULL means the count was
--   typed as a plain total (the old flow) or is a float-only row.
--   The server validates the breakdown: every key must be a known
--   Pakistani denomination, every count a non-negative integer,
--   and the breakdown sum must equal counted_cash_paisa.
--
-- Numbering: 197 (payroll off options), 198 (purchase return) and
-- 199 (branch switcher) are in flight on staging; this was numbered
-- 200 when written — but the color-scheme train ALSO took 200 on
-- staging (tenant_settings.color_scheme). The collision is
-- harmless: the ALTER is IF NOT EXISTS and the version insert is
-- ON CONFLICT DO NOTHING, so whichever 200 lands first owns the
-- version row and the other still applies its own DDL. The column
-- is this migration's identity, not the version number — verify by
-- the column, not by max(version). On live (196) this file applies
-- cleanly either way.
-- ============================================================================

ALTER TABLE retail_cash_counts
    ADD COLUMN IF NOT EXISTS denominations_paisa jsonb;

INSERT INTO _meta.schema_version (version, description)
VALUES (200, 'Cash drawer note: retail_cash_counts.denominations_paisa (jsonb breakdown of the counted cash by note/coin denomination)')
ON CONFLICT (version) DO NOTHING;
