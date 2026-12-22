-- 258: Sync customization settings shared live <-> offline
-- (owner Dec 22, 2026). The header Sync popup exists on BOTH
-- sides now: live and the offline main computer show the same
-- categories/directions/auto/interval, and whichever side the
-- owner changed last wins (updated_at), the other side adopts
-- it on the next sync. One row per tenant; settings jsonb is
-- { syncEnabled, autoSync, intervalMinutes, categories }.
-- The row travels through the normal sync paths: pull
-- allowlist down, master-change capture up. Printer/device
-- settings are never part of it.

CREATE TABLE IF NOT EXISTS offline_sync_settings (
    tenant_id  uuid PRIMARY KEY REFERENCES tenants (id) ON DELETE CASCADE,
    settings   jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_by uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE offline_sync_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS offline_sync_settings_tenant_isolation ON offline_sync_settings;
CREATE POLICY offline_sync_settings_tenant_isolation ON offline_sync_settings
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON offline_sync_settings TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (258, 'Offline sync customization settings shared live/offline: offline_sync_settings (per-tenant jsonb categories/directions/auto/interval, newer change wins both ways, owner Dec 22)')
ON CONFLICT (version) DO NOTHING;
