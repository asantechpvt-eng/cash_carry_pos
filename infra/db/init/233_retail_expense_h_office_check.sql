-- AsanTech POS — 233: Expense paid_from CHECK allows 'h_office' (owner Dec 11, 2026)
-- ============================================================================
-- Migration 232 added expenses.h_office_account_id, but the
-- pre-existing CHECK expenses_paid_from_check only allows
-- cash/bank/card/owner_pocket — so an H-Office-paid expense
-- failed on INSERT ("violates check constraint"). Caught by the
-- staging expense drive before live. Widen the CHECK to include
-- 'h_office'; 'owner_pocket' stays (historical rows keep it).
-- ============================================================================

ALTER TABLE expenses DROP CONSTRAINT IF EXISTS expenses_paid_from_check;
ALTER TABLE expenses ADD CONSTRAINT expenses_paid_from_check
  CHECK (paid_from = ANY (ARRAY['cash'::text, 'bank'::text, 'card'::text, 'owner_pocket'::text, 'h_office'::text]));

INSERT INTO _meta.schema_version (version, description)
VALUES (233, 'Expense paid_from CHECK allows h_office (owner Dec 11 H-Office expense source); owner_pocket kept for historical rows')
ON CONFLICT (version) DO NOTHING;
