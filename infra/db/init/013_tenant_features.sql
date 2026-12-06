-- ============================================================================
-- AsanTech POS — 013: Per-tenant feature control (Platform)
-- ============================================================================
-- Builds on 001–012. One new tenant table:
--
--   tenant_features — the platform's per-restaurant feature switches.
--   One row per (tenant, feature) OVERRIDE. The semantics are
--   deliberately ABSENCE-MEANS-ENABLED: a feature with no row is ON.
--   Every tenant that exists today (and every tenant provisioned later)
--   therefore starts with the full feature set and loses nothing; the
--   platform writes a row only when it changes a switch. The full
--   effective set is always computable: FEATURE_KEYS (lib/feature-keys.ts)
--   with each key's stored `enabled` where a row exists, else true.
--
--   Toggleable keys (mapped to route families in the app):
--     kds, waiter, rider, online_store, loyalty, accounting, inventory,
--     payroll, customers, reports.
--   The always-on core (auth, home, till, orders, menu, settings) has
--   NO keys and can never be switched off — a restaurant can never be
--   locked out of selling.
--
--   RLS: the standard tenant isolation policy, exactly like every other
--   tenant table. Tenant sessions read their own rows under withTenant;
--   platform reads/writes for a tenant also run through withTenant(that
--   tenant) (the same door platformAudit uses) — no SECURITY DEFINER
--   function and no cross-tenant read is introduced.
-- ============================================================================

CREATE TABLE IF NOT EXISTS tenant_features (
    tenant_id   uuid        NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
    feature_key text        NOT NULL,
    enabled     boolean     NOT NULL DEFAULT true,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, feature_key)
);

ALTER TABLE tenant_features ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_features_tenant_isolation ON tenant_features;
CREATE POLICY tenant_features_tenant_isolation ON tenant_features
    USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_features TO pos_app;

INSERT INTO _meta.schema_version (version, description)
VALUES (13, 'Per-tenant feature control: tenant_features (absence-means-enabled overrides; platform toggles, API + sidebar enforcement)')
ON CONFLICT (version) DO NOTHING;
