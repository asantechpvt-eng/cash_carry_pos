-- ============================================================================
-- 178 — DoE Train B: per-branch blind cash counts.
-- ============================================================================
-- retail_cash_counts has carried a branch_id column since 062, but
-- nothing ever scoped by it: the float-only lookup matched on
-- (business_date, counter_no) alone, the expected-cash query
-- summed cash sales for the counter across ALL branches, and the
-- GET list had no branch filter — so a count taken at branch B
-- counter 1 silently updated branch A's float-only row and both
-- branches' cash mixed into one expected figure.
--
-- This migration makes the column effective (idempotent — the
-- column already exists, so ADD COLUMN IF NOT EXISTS is a no-op
-- on databases that have it) and adds the composite index the
-- per-branch lookups need: one float-only row per
-- (tenant, business date, branch, counter).
--
-- Existing rows keep their stored branch_id (NULL = recorded
-- before any branch was passed — the old unscoped behaviour);
-- no count is rewritten and no money changes.
-- ============================================================================

ALTER TABLE retail_cash_counts
    ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES branches (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_retail_cash_counts_branch_day
    ON retail_cash_counts (tenant_id, business_date, branch_id, counter_no);

INSERT INTO _meta.schema_version (version, description)
VALUES (178, 'DoE Train B per-branch blind cash counts: retail_cash_counts.branch_id made effective (column since 062) + (tenant, business_date, branch, counter) index so the float lookup, expected cash and list are branch-scoped')
ON CONFLICT (version) DO NOTHING;
