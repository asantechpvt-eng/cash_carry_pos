-- ============================================================================
-- 177 — DoE Train B: exact per-branch supplier payables.
-- ============================================================================
-- Until now a per-branch supplier payable was only ever
-- "attributable" activity: GRN purchases carry branch_id (038),
-- but supplier_transactions (141: opening / payment / adjustment)
-- and retail_purchase_returns (059: sent RTV claims) carry NO
-- branch — so the D3 per-branch ledger deliberately excluded the
-- manual rows and the batch-attributed returns, and a per-branch
-- balance was the attributable balance, not the full payable.
-- This migration adds the missing branch dimension so the
-- per-branch payable is EXACT (manual rows included):
--
--   * supplier_transactions.branch_id — recorded at write time
--     (opening / payment / adjustment routes pass the branch the
--     cashier was working at; NULL = legacy row, written before
--     this migration — consolidated-only, never guessed at).
--   * retail_purchase_returns.branch_id — recorded at send time
--     (the return's branch; NULL = legacy row — the old
--     batch-attribution rule still applies as the fallback).
--
-- Existing rows all read NULL — no money changes, no payable
-- moves: the consolidated ledger (branch = all) reads exactly as
-- before, and a per-branch view now sums GRNs + stored-branch
-- returns + stored-branch manual rows for that branch, with the
-- NULL-branch remainder reported separately as unattributed.
-- ============================================================================

ALTER TABLE supplier_transactions
    ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES branches (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_transactions_branch
    ON supplier_transactions (tenant_id, branch_id, created_at);

ALTER TABLE retail_purchase_returns
    ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES branches (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_purchase_returns_branch
    ON retail_purchase_returns (tenant_id, branch_id, created_at);

INSERT INTO _meta.schema_version (version, description)
VALUES (177, 'DoE Train B exact per-branch supplier payables: supplier_transactions.branch_id + retail_purchase_returns.branch_id (NULL = legacy row, consolidated-only) + per-branch indexes')
ON CONFLICT (version) DO NOTHING;
