-- ============================================================================
-- AsanTech POS — 204: Retail Audit Stock (owner order, Dec 8, 2026)
-- ============================================================================
-- Audit Stock = a physical stock audit as a first-class flow, built on
-- the existing stock-count tables (057) so no second stock-write
-- path is invented:
--   * retail_stock_counts gains count_type 'audit' (the audit session:
--     a date, who counted, optional remarks, and the branch it audits)
--     plus a branch_id, so a Branch 2 audit never touches Branch 1
--     stock. Audit lines are PRODUCT-level (batch_id NULL, expected =
--     branch-scoped on-hand at audit start), one row per product — the owner
--     counts items, not batches.
--   * retail_stock_count_lines gains adjusted_at / adjusted_by: a line
--     adjusted once (per-row Adjust) is locked — applying it again is
--     a no-op, never a double count.
--   * retail_stock_adjustments gains reason_code 'audit_variance':
--     every applied audit variance lands in the same adjustment
--     ledger every other stock correction uses, audit-logged.
--
-- Variance rule (owner spec): variance = counted - expected.
-- Negative variance (physical < system) is a loss — shown RED.
-- Positive variance (physical > system) is a gain — shown GREEN.
-- Variance amount = variance x batch/product cost.
-- Optional fields stay optional: remarks may be empty; the audit
-- date defaults to today (past allowed, future refused server-side);
-- counted_by defaults to the current user. Nothing optional blocks
-- a save or an adjust.
-- ============================================================================

-- 1. Audit is a count type.
ALTER TABLE retail_stock_counts
  DROP CONSTRAINT IF EXISTS retail_stock_counts_count_type_check;
ALTER TABLE retail_stock_counts
  ADD CONSTRAINT retail_stock_counts_count_type_check
  CHECK (count_type IN ('full', 'cycle', 'audit'));

-- 2. The audit session: which branch, which date, who counted,
-- optional remarks.
ALTER TABLE retail_stock_counts
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES branches (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS audit_date date,
  ADD COLUMN IF NOT EXISTS counted_by text,
  ADD COLUMN IF NOT EXISTS remarks text;
CREATE INDEX IF NOT EXISTS idx_retail_stock_counts_tenant_type
    ON retail_stock_counts (tenant_id, count_type, created_at DESC);

-- 3. Per-line applied tracking (idempotent per-row Adjust).
ALTER TABLE retail_stock_count_lines
  ADD COLUMN IF NOT EXISTS adjusted_at timestamptz,
  ADD COLUMN IF NOT EXISTS adjusted_by uuid REFERENCES users (id) ON DELETE SET NULL;

-- 4. The audit variance reason code. The new CHECK must keep every
-- reason the live constraint already allows: the live definition
-- carries 'production_wastage' and 'leftover_spoilage' too
-- (production adjustments), and staging rows already use both —
-- a list built from the retail-only reasons would refuse the
-- migration on existing rows. 'audit_variance' is the one addition.
ALTER TABLE retail_stock_adjustments
  DROP CONSTRAINT IF EXISTS retail_stock_adjustments_reason_code_check;
ALTER TABLE retail_stock_adjustments
  ADD CONSTRAINT retail_stock_adjustments_reason_code_check
  CHECK (reason_code IN ('damage', 'expiry', 'theft', 'correction', 'count_variance', 'audit_variance', 'other', 'production_wastage', 'leftover_spoilage'));

INSERT INTO _meta.schema_version (version, description)
VALUES (204, 'Audit Stock (owner Dec 8): count_type audit on retail_stock_counts (branch_id, audit_date, counted_by, remarks), adjusted_at/adjusted_by on count lines for idempotent per-row Adjust, audit_variance reason code on the adjustment ledger.')
ON CONFLICT (version) DO NOTHING;
