-- ============================================================================
-- AsanTech POS — 215: Per-user permission ticks (owner Dec 9, 2026
-- "han bna do", Nimbus copy 3/5 — granular permissions).
--
-- retail_user_permissions: tenant × user × permission → allowed.
-- NO ROW means the role's legacy access (what the role gates
-- allowed before this feature), so every existing user keeps
-- exactly today's access on deploy — nobody loses or gains
-- silently. Saving ticks in Users stores one row per permission,
-- so an untick is explicit. The owner is never restricted (the
-- server ignores rows for owners). Branch lock is untouched.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS / DROP POLICY IF EXISTS /
-- ON CONFLICT DO NOTHING, like every migration.
-- ============================================================================

CREATE TABLE IF NOT EXISTS retail_user_permissions (
    tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    permission text NOT NULL,
    allowed    boolean NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, user_id, permission)
);
CREATE INDEX IF NOT EXISTS idx_retail_user_permissions_user
    ON retail_user_permissions (tenant_id, user_id);

ALTER TABLE retail_user_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retail_user_permissions_tenant_isolation ON retail_user_permissions;
CREATE POLICY retail_user_permissions_tenant_isolation ON retail_user_permissions
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON retail_user_permissions TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (215, 'Per-user permission ticks (owner Dec 9, Nimbus copy 3/5): retail_user_permissions tenant/user/permission -> allowed (no row = role legacy access, existing users unchanged; owner never restricted; RLS tenant-isolated, pos_app granted).')
ON CONFLICT (version) DO NOTHING;
