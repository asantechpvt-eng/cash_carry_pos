-- ============================================================================
-- AsanTech POS — 200: Retail color scheme builder (tenant theme customization)
-- ============================================================================
-- Owner order, 8 Dec 2026: "Setting configuration m ak color scheme
-- wala option b dalo ta k owner light mode or dark dono ki color
-- scheme khud b bna sky or buttons ki b sath etc" — the owner builds
-- the colour scheme himself, separately for light and dark mode
-- (primary, buttons, accent, success, background, surface, text),
-- from Settings -> System Configuration -> Color Scheme.
--
-- One value per tenant, stored on the tenant_settings row:
--
--   color_scheme — a jsonb object { light: {...}, dark: {...} },
--     each mode holding any subset of the eight #rrggbb fields
--     (primary, buttonBg, buttonText, accent, success, background,
--     surface, text). NULL = no custom scheme (the current Alkareem
--     look: brand_color #1fa84a + the standard light/dark tokens).
--     A partial mode falls back field-by-field to the defaults in
--     lib/color-scheme.ts, so a saved scheme can never break the UI.
--
-- Written ONLY through PATCH /api/retail/settings/color-scheme
-- (owner-only, retail tenants), validated strictly in
-- lib/color-scheme.ts. Read by AppShell through GET
-- /api/settings/general (same channel as brand_color) and applied
-- as CSS variables on <html> per mode. No RLS change —
-- tenant_settings already carries the tenant policy.
-- No data change: every existing tenant reads NULL and renders
-- exactly as before.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS color_scheme jsonb NULL;

INSERT INTO _meta.schema_version (version, description)
VALUES (200, 'Retail color scheme builder (owner Dec 8): tenant_settings.color_scheme jsonb — per-mode (light/dark) primary, buttonBg, buttonText, accent, success, background, surface, text; NULL = the current Alkareem look')
ON CONFLICT (version) DO NOTHING;
