-- ============================================================================
-- AsanTech POS — 228: Purchase return books + cancel reversal
-- (owner Dec 10, 2026 full-sweep: purchase-return + voucher gaps)
-- ============================================================================
-- GRN post and purchase-return send now journal (Dr Inventory /
-- Cr Supplier Payable and the mirror), linked by journal_entry_id
-- so Account Transactions ties to the supplier payable. A sent or
-- draft return can be cancelled by owner/supervisor: stock and
-- payable come back, the journal reverses, and the row stays as
-- 'cancelled' with who/when/why — never silently deleted.
-- ============================================================================

ALTER TABLE retail_grns
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid
        REFERENCES journal_entries (id) ON DELETE SET NULL;

ALTER TABLE retail_purchase_returns
    ADD COLUMN IF NOT EXISTS journal_entry_id uuid
        REFERENCES journal_entries (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancelled_by uuid
        REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
    ADD COLUMN IF NOT EXISTS cancel_reason text;

ALTER TABLE retail_purchase_returns
    DROP CONSTRAINT IF EXISTS retail_purchase_returns_status_check;
ALTER TABLE retail_purchase_returns
    ADD CONSTRAINT retail_purchase_returns_status_check
    CHECK (status IN ('draft', 'sent', 'cancelled'));

INSERT INTO _meta.schema_version (version, description)
VALUES (228, 'Purchase return books (owner Dec 10 full-sweep): retail_grns.journal_entry_id + retail_purchase_returns.journal_entry_id/cancelled_by/cancelled_at/cancel_reason, status gains cancelled — GRN post Dr Inventory/Cr Supplier Payable, return send mirror, owner/supervisor cancel reversal restores stock+payable')
ON CONFLICT (version) DO NOTHING;
