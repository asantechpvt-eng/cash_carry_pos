-- Offline POS live-data import (LOCAL database only, owner
-- Dec 15, 2026: live data sara offline, first full then delta).
-- Import progress is resumable: if the app/internet stops mid
-- full-import (46k+ products), the next sync continues the same
-- snapshot from the saved per-table cursor instead of starting
-- over or duplicating rows (upsert by preserved live UUID).

ALTER TABLE offline_sync_state
    ADD COLUMN IF NOT EXISTS source_tenant_id uuid,
    ADD COLUMN IF NOT EXISTS full_import_completed_at timestamptz,
    ADD COLUMN IF NOT EXISTS import_progress jsonb;

-- Stock batches imported from live are reconciled against the
-- live snapshot on every sync (a batch deleted/sold out on live
-- must not keep showing stock offline). Batches created locally
-- (offline GRN) carry false and are never reconciled away.
ALTER TABLE stock_batches
    ADD COLUMN IF NOT EXISTS offline_imported boolean NOT NULL DEFAULT false;
