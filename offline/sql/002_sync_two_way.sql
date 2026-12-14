-- Offline POS two-way sync (LOCAL database only, owner Dec 15, 2026).
-- Change tracking + conflict log + tombstones + auto-sync settings.

ALTER TABLE offline_sync_state
    ADD COLUMN IF NOT EXISTS auto_sync boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS sync_interval_minutes integer NOT NULL DEFAULT 5
        CHECK (sync_interval_minutes IN (1,5,10,15,30,60));

CREATE TABLE IF NOT EXISTS sync_conflicts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity        text NOT NULL,
    entity_id     uuid NOT NULL,
    winner_device text,
    loser_device  text,
    winner_at     timestamptz,
    loser_at      timestamptz,
    loser_data    jsonb,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sync_tombstones (
    entity     text NOT NULL,
    entity_id  uuid NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT now(),
    device_id  uuid,
    synced_at  timestamptz,
    PRIMARY KEY (entity, entity_id)
);

-- Stock movement ledger for sync: deltas only, applied once by UUID.
CREATE TABLE IF NOT EXISTS sync_stock_movements (
    id          uuid PRIMARY KEY,
    product_id  uuid NOT NULL,
    branch_id   uuid,
    delta       numeric(14,3) NOT NULL,
    reason      text NOT NULL, -- sale | grn | adjustment | return | transfer
    device_id   uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    synced_at   timestamptz
);

GRANT SELECT, INSERT, UPDATE, DELETE
    ON sync_conflicts, sync_tombstones, sync_stock_movements TO pos_app;
