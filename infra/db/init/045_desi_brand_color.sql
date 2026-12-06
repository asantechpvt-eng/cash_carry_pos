-- ============================================================================
-- AsanTech POS — 045: Desi till brand colour (tenant theme customization)
-- ============================================================================
-- Builds on 044 (schema v44). The Desi Restaurant Pack's owner can set
-- his own brand colour for the Desi till — matched to the restaurant's
-- logo — from Settings (owner order, 19 Oct 2026). One value per
-- tenant, stored on the tenant_settings row the general-settings
-- endpoint already owns:
--
--   brand_color — a "#rrggbb" hex string. NULL = the default Desi
--                 orange (#F97316), i.e. every tenant that never sets
--                 it renders exactly as before, in both till themes.
--
-- Written ONLY through PUT /api/settings/general (owner + PIN), which
-- validates the hex and refuses the key for non-desi tenants. Read by
-- the till via the same settings payload it already loads; only the
-- DesiTill component consumes it — the standard till, the waiter app
-- and retail never read the column.
-- No RLS change — tenant_settings already carries the tenant policy.

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS brand_color text NULL;

-- Hex-shape CHECK, added only when not already present (named
-- explicitly so a re-run of this file is a no-op).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'tenant_settings_brand_color_check'
           AND conrelid = 'tenant_settings'::regclass
    ) THEN
        ALTER TABLE tenant_settings
            ADD CONSTRAINT tenant_settings_brand_color_check
            CHECK (brand_color IS NULL OR brand_color ~ '^#[0-9a-fA-F]{6}$');
    END IF;
END $$;

INSERT INTO _meta.schema_version (version, description)
VALUES (45, 'Desi till brand colour: tenant_settings.brand_color (text NULL, CHECK #rrggbb) — the desi_restaurant owner''s own accent for the Desi till, set via Settings; NULL = the default orange #F97316, exactly the pre-045 look')
ON CONFLICT (version) DO NOTHING;
