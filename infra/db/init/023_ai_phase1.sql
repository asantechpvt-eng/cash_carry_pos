-- ============================================================================
-- AsanTech POS — 023: AI Phase 1 (Smart Alerts + role-wise AI agents)
-- ============================================================================
-- Builds on 001–022. AI Phase 1 is deliberately thin in the database:
--
--   * The platform feature key "ai" needs NO schema change — feature
--     keys are data in tenant_features (013) with absence-means-enabled
--     semantics, so the new key is simply a new value the code knows
--     about (lib/feature-keys.ts). No rows are inserted: every tenant
--     keeps the default (enabled) until the platform switches it off.
--
--   * Smart Alerts reuse existing canonical thresholds wherever they
--     already live: low stock uses ingredients.reorder_level (M10),
--     staff flags use the Theft Radar limits on tenant_settings (020),
--     KDS waiting uses tenant_settings.kds_stale_minutes (005). The
--     ONE limit that has no home yet is how long a till session may
--     stay open before it deserves attention:
--
--   alert_long_session_hours — flag an OPEN till session older than
--                              this many hours (default 12).
--
-- The AI model itself holds no state in this database: detection is
-- deterministic SQL over the canonical rows, and the model only ever
-- phrases figures the server hands it (see lib/ai/).
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN alert_long_session_hours integer NOT NULL DEFAULT 12
        CHECK (alert_long_session_hours BETWEEN 1 AND 168);

INSERT INTO _meta.schema_version (version, description)
VALUES (23, 'AI Phase 1: alert_long_session_hours on tenant_settings (default 12) for Smart Alerts; the "ai" platform feature key is data-only under 013 absence-means-enabled — no tenant_features rows needed')
ON CONFLICT (version) DO NOTHING;
