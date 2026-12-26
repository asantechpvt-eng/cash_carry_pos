-- ============================================================================
-- 263: A day's expected cash may be NEGATIVE — let it close
-- (owner Dec 26, 2026, photo: Shift Close — Sun, 13 Dec)
-- ============================================================================
-- Migration 062 put CHECK (expected_cash_paisa >= 0) on
-- retail_cash_counts. Expected cash is a COMPUTED figure, not cash
-- anyone counted: float + cash sale + received + receiving
-- − owner cash out − cash expenses − cash supplier payments
-- − safe drops − bank deposits. On a day where more cash went
-- OUT of the drawer than came in (supplier payments / expenses /
-- owner out beyond the day's float + sales), the honest expected
-- figure is negative — the owner's own screen showed
-- "Cash you should have: −Rs 49,500" for Sun, 13 Dec.
--
-- Every close path (easy Shift Close, blind count, drawer note,
-- pending-day settle, previous-shift closing step, offline sync
-- apply) writes that figure through submitCashCount into
-- expected_cash_paisa, so the CHECK rejected the whole close
-- with SQLSTATE 23514, surfaced to the cashier only as
-- "A value is outside its allowed range" (lib/pg-errors.ts).
-- The day could never settle, and — pending days settling
-- oldest first — it blocked every later day behind it.
--
-- Fix: drop the >= 0 restriction on expected_cash_paisa ONLY.
-- It stays a plain nullable bigint: NULL = not closed yet, any
-- other value = the drawer's true expected figure, negative
-- included. The cashier-entered amounts keep their guards —
-- counted_cash_paisa, float_paisa, deposit_paisa and
-- next_float_paisa are physical cash a person held, and stay
-- >= 0. Variance keeps its locked definition (counted −
-- expected): counted Rs 0 against expected −Rs 49,500 is a
-- +Rs 49,500 variance, hit to the books exactly like any other
-- day (migration 207). No formula changes.
-- ============================================================================

ALTER TABLE retail_cash_counts
    DROP CONSTRAINT IF EXISTS retail_cash_counts_expected_cash_paisa_check;

INSERT INTO _meta.schema_version (version, description)
VALUES (263, 'Retail cash counts: expected_cash_paisa may be negative (drop the 062 >= 0 CHECK) — a day whose cash-out exceeded float + sales has an honestly negative "cash you should have" and must still Shift Close / settle; counted/float/deposit/next_float stay >= 0 (owner Dec 26, Sun 13 Dec close blocked with "A value is outside its allowed range")')
ON CONFLICT (version) DO NOTHING;
