-- ============================================================================
-- AsanTech POS — 243: Alkareem AK red/gold colour scheme (owner 16 Dec 2026)
-- ============================================================================
-- Owner order: "color scheme poori AK logo red/gold live+offline,
-- green sirf Cash+". The cashcarry tenant's saved brand colour and
-- colour scheme move from the old green (#1fa84a) to the AK logo
-- colours (red #c1272d / gold #c88632, sampled from the logo —
-- lib/tenant-branding.ts AK_RED/AK_GOLD; scheme = the new
-- DEFAULT_COLOR_SCHEME in lib/color-scheme.ts, success stays green
-- for Cash+ only).
--
-- Scoped to slug 'cashcarry' ONLY: every other tenant (restaurant,
-- bakery, department store) is untouched. Idempotent: re-running
-- writes the same values. A cashcarry tenant with no settings row
-- yet gets one (defaults fill the rest).
-- ============================================================================

INSERT INTO tenant_settings (tenant_id, brand_color, color_scheme)
SELECT t.id,
       '#c1272d',
       '{
          "light": {
            "primary": "#c1272d", "buttonBg": "#c1272d",
            "buttonText": "#ffffff", "accent": "#a31621",
            "success": "#10b981", "background": "#fbf3ec",
            "surface": "#ffffff", "text": "#2a1414"
          },
          "dark": {
            "primary": "#c1272d", "buttonBg": "#c1272d",
            "buttonText": "#ffffff", "accent": "#e0a83c",
            "success": "#10b981", "background": "#140d0d",
            "surface": "#211414", "text": "#f7ecec"
          }
        }'::jsonb
FROM tenants t
WHERE t.slug = 'cashcarry'
ON CONFLICT (tenant_id) DO UPDATE
SET brand_color = EXCLUDED.brand_color,
    color_scheme = EXCLUDED.color_scheme;

INSERT INTO _meta.schema_version (version, description)
VALUES (243, 'Alkareem AK red/gold scheme (owner Dec 16): cashcarry tenant_settings brand_color #c1272d + color_scheme red/gold, green only for Cash+ success')
ON CONFLICT (version) DO NOTHING;
