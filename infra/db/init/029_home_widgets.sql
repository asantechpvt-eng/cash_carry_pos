-- ============================================================================
-- AsanTech POS — 029: Home dashboard widgets
-- ============================================================================
-- Number confirmed at merge time: lands as 029 in the final landing
-- order (024 panel, 025 reservations, 026 promotions, 027 invoice,
-- 028 delivery, 029 display, 030 feedback, 031 staff, 032 card,
-- 033 DOB, 034 notifications).
--
-- Builds on 001–028. Display Customize (owner-approved, modelled on
-- Axsura's Display settings): the tenant chooses which blocks appear
-- on the Home operations dashboard. Stored as ONE jsonb value on
-- tenant_settings — the same storage shape the till panel pack uses
-- for till_panel_layout — keyed "home_widgets":
--
--   { "summary": bool, "kpi_sales": bool, "kpi_orders": bool,
--     "kpi_avg": bool, "kpi_sessions": bool, "attention": bool,
--     "chart": bool, "top_items": bool, "quick_actions": bool }
--
-- NULL (the default) = the standard dashboard: every block ON. The app
-- normalizes leniently (lib/home-widgets): a missing key, a non-boolean
-- value or a malformed row can only fall back toward all-ON, never hide
-- a block the tenant did not choose to hide deliberately via the
-- validated settings write.
-- ============================================================================

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS home_widgets jsonb;

INSERT INTO _meta.schema_version (version, description)
VALUES (29, 'Display Customize: tenant_settings.home_widgets jsonb (default NULL = all Home dashboard blocks on) — per-tenant visibility map over summary/KPI cards/attention strip/hour chart/top items/quick actions, edited in Settings → Display')
ON CONFLICT (version) DO NOTHING;
