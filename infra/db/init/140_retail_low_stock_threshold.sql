-- ============================================================================
-- AsanTech POS — 140: Retail low-stock alert level (Xona parity, Phase 3)
-- ============================================================================
-- retail_low_stock_threshold — per-tenant low-stock alert level, in
-- base units (default 5, the Xona default and the value the retail
-- stock screen has always classified against). A product whose total
-- on-hand quantity is at or below this level counts as low stock.
--
-- Why a column (not a code constant): tenant_settings is a
-- FIXED-COLUMN table — there is no JSON/settings bag to store a
-- per-tenant value in — so a tenant-customizable threshold needs a
-- real column. DEFAULT 5 preserves the current behaviour exactly
-- for every tenant that never opens the setting.
--
-- Numbering: 140. Renumbered from 089 on 2026-11-09: the shared line
-- had already used 088–092 for other migrations (staging shows
-- 088 non-food ingredients, 089 section on purchases, 090 staff
-- requests, 092 till expenses), so the Xona phases moved above the
-- line max 138 (139–143). Each file inserts its own
-- _meta.schema_version row, as 070 did after 071 — gaps are harmless.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS retail_low_stock_threshold integer NOT NULL DEFAULT 5
        CHECK (retail_low_stock_threshold >= 0 AND retail_low_stock_threshold <= 100000);

INSERT INTO _meta.schema_version (version, description)
VALUES (140, 'Retail low-stock alert level (Xona parity P3): tenant_settings.retail_low_stock_threshold default 5, editable in Retail Settings > Stock & Pricing Operations')
ON CONFLICT (version) DO NOTHING;
