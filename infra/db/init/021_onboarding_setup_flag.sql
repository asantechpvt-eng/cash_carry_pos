-- ============================================================================
-- AsanTech POS — 021: First-run setup (onboarding wizard) flag
-- ============================================================================
-- Builds on 001–020. The tenant-side first-run wizard (Home) walks a new
-- restaurant's owner through picking a starter menu (template / empty /
-- CSV), a quick tables setup and the first next steps. It appears only
-- while the tenant's menu is EMPTY and this flag is false:
--
--   tenant_settings.setup_dismissed — the owner finished the wizard or
--   chose "Skip setup". Persisting it here (next to every other tenant
--   preference) means the wizard never nags again on any device, while
--   tenants whose menu is already non-empty never see it at all — the
--   wizard's visibility rule is (owner role) AND (0 menu items) AND
--   (setup_dismissed = false). Existing tenant_settings rows take the
--   column default false; both production tenants have non-empty menus,
--   so nothing changes for them.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS setup_dismissed boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (21, 'Onboarding wizard flag: tenant_settings.setup_dismissed (default false) — the first-run wizard shows only to an owner whose menu is empty and who has not finished/skipped setup')
ON CONFLICT (version) DO NOTHING;
