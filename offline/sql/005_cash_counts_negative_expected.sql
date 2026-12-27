-- Offline POS guard (LOCAL database only, owner Dec 27, 2026):
-- migration 263 dropped the retail_cash_counts CHECK
-- (expected_cash_paisa >= 0) so a day whose cash-out exceeded
-- float + sales (honestly negative "cash you should have")
-- can close. A local database whose _offline_applied already
-- lists 263 while the constraint somehow survived (snapshot /
-- restored databases) would keep rejecting exactly those
-- closes with SQLSTATE 23514 forever — the owner's two
-- negative days (20 Dec −Rs 50,001, 22 Dec −Rs 6,845) could
-- not settle by any route. This drop is idempotent insurance:
-- on a healthy database it changes nothing.

ALTER TABLE retail_cash_counts
    DROP CONSTRAINT IF EXISTS retail_cash_counts_expected_cash_paisa_check;
