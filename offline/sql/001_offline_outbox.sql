-- Offline POS Phase 1 — sync outbox (LOCAL database only).
-- This file is applied by offline/launcher.mjs to the counter PC's
-- own database. It is never applied to the live server.
--
-- Every change that must reach the server is written here in the
-- same local transaction as the change itself, then pushed when
-- internet is available. entity_id is a client-generated UUID, so
-- the server can dedupe: sending the same row twice never creates
-- a duplicate bill (retail_sales.client_ref already enforces this
-- for sales on the server side).

CREATE TABLE IF NOT EXISTS offline_outbox (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL,
    branch_id     uuid,
    entity        text NOT NULL,          -- sale | stock_movement | product | price | customer | supplier | branch_transfer | session | day_close
    entity_id     uuid NOT NULL,          -- client-generated UUID of the row
    action        text NOT NULL DEFAULT 'upsert',  -- upsert | delete
    payload       jsonb NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    synced_at     timestamptz,
    attempts      integer NOT NULL DEFAULT 0,
    last_error    text,
    UNIQUE (entity, entity_id, action)
);
CREATE INDEX IF NOT EXISTS idx_offline_outbox_pending
    ON offline_outbox (created_at) WHERE synced_at IS NULL;

CREATE TABLE IF NOT EXISTS offline_sync_state (
    id              integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    device_id       uuid NOT NULL DEFAULT gen_random_uuid(),
    last_pull_at    timestamptz,
    last_push_at    timestamptz,
    server_url      text
);
INSERT INTO offline_sync_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

GRANT SELECT, INSERT, UPDATE, DELETE ON offline_outbox, offline_sync_state TO pos_app;
