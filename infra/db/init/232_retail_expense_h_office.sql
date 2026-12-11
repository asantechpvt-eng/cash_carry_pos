-- AsanTech POS — 232: Expense paid from an H-Office account (owner Dec 11, 2026)
-- ============================================================================
-- Owner: "idr cashier k pas option ho k H-Office k kisi account sy
-- agr pay krna chahye koi b expense to Owner k khny pr pay krna sky"
-- An expense may now be paid FROM a named H-Office ledger account:
--   * H-Office balance REDUCES (ledger Paid Out), drawer/bank untouched.
--   * Journal is Dr expense head / Cr Owner's Equity (3000) — the
--     expense still hits profit; the money came from H-Office's
--     holding, not the shop's drawer. (Same mirror rule as the
--     Dec 11 direction fix: the H-Office ledger balance is the
--     negative of the equity 3000 sub-balance.)
--   * No paid_from CHECK exists on expenses (TEXT), so 'h_office'
--     stores as-is; only the link column is new. Old rows keep
--     h_office_account_id NULL and read exactly as before.
-- ============================================================================

ALTER TABLE expenses
  ADD COLUMN IF NOT EXISTS h_office_account_id uuid REFERENCES h_office_accounts(id) ON DELETE SET NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (232, 'Expense paid from H-Office: h_office_account_id on expenses (owner Dec 11); ledger Paid Out, drawer untouched, journal Dr expense / Cr Owner Equity 3000')
ON CONFLICT (version) DO NOTHING;
