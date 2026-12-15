-- 242: Offline POS (renumbered from 239, which single-login took) two-way sync server tables (owner Dec 15, 2026).
-- Local update -> live, live update -> local, stock kahin se bhi
-- update ho dono taraf jaye. Master records last-write-wins with a
-- visible conflict log; stock moves as delta movements applied once
-- by UUID (never absolute overwrite, never double count); deletes
-- sync as tombstones. Money rows stay append-only via client_ref.

CREATE TABLE IF NOT EXISTS offline_sync_devices (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    branch_id    uuid,
    name         text NOT NULL,
    token_sha256 text NOT NULL,
    last_seen_at timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sync_change_log (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    entity      text NOT NULL,
    entity_id   uuid NOT NULL,
    action      text NOT NULL DEFAULT 'upsert',
    payload     jsonb NOT NULL,
    device_id   uuid,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sync_change_log_pull
    ON sync_change_log (tenant_id, updated_at);

CREATE TABLE IF NOT EXISTS sync_conflicts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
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
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    entity     text NOT NULL,
    entity_id  uuid NOT NULL,
    deleted_at timestamptz NOT NULL DEFAULT now(),
    device_id  uuid,
    PRIMARY KEY (tenant_id, entity, entity_id)
);

CREATE TABLE IF NOT EXISTS sync_stock_movements (
    id          uuid PRIMARY KEY,
    tenant_id   uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    product_id  uuid NOT NULL,
    branch_id   uuid,
    delta       numeric(14,3) NOT NULL,
    reason      text NOT NULL,
    device_id   uuid,
    created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE offline_sync_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_change_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_conflicts ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_tombstones ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_stock_movements ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['offline_sync_devices','sync_change_log','sync_conflicts','sync_tombstones','sync_stock_movements'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant_isolation', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      t || '_tenant_isolation', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE, DELETE
    ON offline_sync_devices, sync_change_log, sync_conflicts,
       sync_tombstones, sync_stock_movements TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (242, 'Offline POS two-way sync server tables: devices, change log, conflicts, tombstones, stock movements (owner Dec 15)')
ON CONFLICT (version) DO NOTHING;
