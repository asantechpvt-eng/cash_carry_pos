-- ============================================================================
-- AsanTech POS — 040: Retail tax & FBR readiness settings (Retail POS C3)
-- ============================================================================
-- Builds on 001–039. Assumes tenant_settings (003, extended by many
-- later migrations) and tax_profiles (003) exist.
--
-- FINDING (why this migration exists): tenant_settings is a
-- FIXED-COLUMN table — one row per tenant, one typed column per
-- setting (003, then 005/007/010/018/020/021/023/024/026/027/029 each
-- ALTER it to add columns). It is NOT a key/value store, so the retail
-- tax settings below cannot be held without new columns. This
-- migration adds exactly those columns, in the established shape.
--
-- The settings are CONFIGURATION / READINESS ONLY:
--   retail_tax_inclusive — whether retail shelf prices already
--     include GST (the retail counterpart of tax_profiles'
--     prices_include_tax, 014). Recorded here for the retail pack;
--     no retail billing path changes in this migration.
--   retail_gst_rate — the retail GST rate (percent). NULL (the
--     default) means "not set for retail": the app then falls back to
--     the tenant's default tax profile rate (tax_profiles, 003) when
--     one exists, else 0. Storing NULL instead of copying the profile
--     rate keeps a later profile change flowing through until the
--     owner explicitly sets a retail rate.
--   fbr_enabled / fbr_pos_id / fbr_invoice_prefix — FBR readiness
--     details for a future integration. There is NO live FBR
--     integration for retail in this build: nothing here is sent
--     anywhere, fbr_enabled=true merely records that the owner
--     intends to activate once a POS ID is registered, and the app
--     warns while fbr_pos_id is still empty. (The restaurant FBR
--     settings live separately in fbr_settings, 010, per branch —
--     these retail columns are tenant-level and store no credential
--     of any kind: no API token column is added, deliberately.)
--
-- Defaults match the documented behaviour, so a tenant that never
-- opens Retail Settings → Tax & FBR keeps today's behaviour exactly:
-- tax added on top, GST rate from the default tax profile, FBR off.
-- No RLS change — tenant_settings already carries its isolation
-- policy (003), which covers the whole row.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_tax_inclusive boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retail_gst_rate numeric(6,3)
        CHECK (retail_gst_rate >= 0 AND retail_gst_rate <= 100),
    ADD COLUMN IF NOT EXISTS fbr_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS fbr_pos_id text,
    ADD COLUMN IF NOT EXISTS fbr_invoice_prefix text;

INSERT INTO _meta.schema_version (version, description)
VALUES (40, 'Retail tax & FBR readiness settings (Retail POS C3): tenant_settings gains retail_tax_inclusive (default false), retail_gst_rate numeric(6,3) NULL = fall back to default tax profile rate, fbr_enabled (default false), fbr_pos_id and fbr_invoice_prefix (both NULL/empty) — configuration only, no live FBR integration and no credential storage')
ON CONFLICT (version) DO NOTHING;
