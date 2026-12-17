-- Offline POS outbox quarantine (LOCAL database only, mix audit
-- Dec 17, 2026): a bill the live server permanently rejects is
-- parked with its reason instead of blocking every later bill
-- and the stock pull forever. Parked rows stay in the outbox
-- (never deleted, client_ref idempotency intact) and surface in
-- the sync status; a rebuilt payload un-parks the row for one
-- fresh attempt.

ALTER TABLE offline_outbox
    ADD COLUMN IF NOT EXISTS parked_at timestamptz,
    ADD COLUMN IF NOT EXISTS park_reason text;

CREATE INDEX IF NOT EXISTS idx_offline_outbox_parked
    ON offline_outbox (parked_at) WHERE parked_at IS NOT NULL;
