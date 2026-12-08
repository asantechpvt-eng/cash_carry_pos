-- ============================================================================
-- AsanTech POS — 202: Retail expiry warning days (owner order Dec 8, 2026)
-- "alert wala ... alert khud e gaib ho jaya kryn thori der bd or
-- notifications m b alerts show hon"
-- ============================================================================
-- Near-expiry alerts (toast + bell) fire for batches expiring within
-- this many days. The stock screen and the alerts API already used
-- the 30-day constant (EXPIRING_SOON_DAYS); this column makes it a
-- tenant setting the owner can change in Settings → Stock settings.
-- Default 30 preserves today's behaviour for tenants that never
-- open the setting.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_expiry_warning_days integer NOT NULL DEFAULT 30;

INSERT INTO _meta.schema_version (version, description)
VALUES (202, 'Retail expiry alerts (owner Dec 8): tenant_settings.retail_expiry_warning_days integer DEFAULT 30 — the window (days) for near-expiry toast + bell alerts; the owner changes it in Settings → Stock settings.')
ON CONFLICT (version) DO NOTHING;
