-- ============================================================================
-- 180 — Candela final: Goods Receipts Posting (audit §4 #48).
-- ============================================================================
-- Candela has a distinct "Goods Receipts Posting" step after the GRN;
-- ours received-and-posted stock in one transaction (C4 fix-notes:
-- "Receive posts stock in one atomic transaction; no separate step
-- added (splitting it would break atomicity)"). This migration adds
-- the third GRN state so the two steps can be split without breaking
-- that atomicity: each step is still one transaction, just a
-- different one.
--
--   draft    — held in the receive wizard / Held GRNs list; editable.
--   received — the delivery is recorded (received_by / received_at),
--              but NO stock has landed and NO supplier payable has
--              moved. This is the new record-only step.
--   posted   — the GRN is posted from Goods Receipts Posting: stock
--              lands in stock_batches (weighted-average merge) and
--              the supplier payable moves. Posting is idempotent —
--              a second post of a 'posted' GRN is refused.
--
-- Existing 'received' rows stay 'received' — they are UNPOSTED until
-- posted from Goods Receipts Posting. No stock or payable is
-- rewritten by this migration: a row that was 'received' under the
-- old one-step flow already landed its stock, and re-posting it
-- would double the stock, so those rows must NOT be auto-posted.
-- They are listed as received-but-unposted on the Posting screen;
-- the owner posts (or leaves) them as a business decision, and the
-- supplier ledger now reads status 'posted', so an old 'received'
-- row drops out of the payable until it is posted — see fix-notes.
-- ============================================================================

ALTER TABLE retail_grns
    DROP CONSTRAINT IF EXISTS retail_grns_status_check;
ALTER TABLE retail_grns
    ADD CONSTRAINT retail_grns_status_check
    CHECK (status IN ('draft', 'received', 'posted'));
ALTER TABLE retail_grns
    ADD COLUMN IF NOT EXISTS posted_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS posted_at timestamptz;

INSERT INTO _meta.schema_version (version, description)
VALUES (180, 'Candela final Goods Receipts Posting: retail_grns status gains posted (draft/received/posted) + posted_by/posted_at; receive becomes record-only and posting lands stock + payable')
ON CONFLICT (version) DO NOTHING;
