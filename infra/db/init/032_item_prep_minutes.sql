-- ============================================================================
-- AsanTech POS — 032 (PROVISIONAL): Per-item prep time for the till card
-- ============================================================================
-- PROVISIONAL NUMBER: written as 032 because 024–028 are already spoken
-- for by the serialized promotion queue and 029 (display) / 030 (feedback)
-- / 031 (staff) are provisionally claimed by queued sibling branches. If
-- the landing order changes, renumber this file + its schema_version row
-- at merge time — nothing else references the number.
--
-- One small, additive change:
--
--   menu_items.prep_minutes — the item's own typical kitchen prep time
--   in whole minutes, shown as a small clock chip on the till item card
--   and in the item dialog ("18 min", the Axsura card's per-item prep
--   signal). NULL = not set = no chip anywhere. This is PER ITEM —
--   distinct from tenant_settings.est_prep_by_type (schema 024), which
--   estimates a whole ORDER's wait by order type for the till EST strip.
--   Display only: no billing, KDS or ticket behaviour reads this column.
--   No RLS change — menu_items already carries the tenant policy.

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS prep_minutes smallint
        CHECK (prep_minutes IS NULL OR prep_minutes BETWEEN 1 AND 600);

INSERT INTO _meta.schema_version (version, description)
VALUES (32, 'Per-item prep time: menu_items.prep_minutes (whole minutes 1–600; NULL = not shown) — clock chip on the till item card + item dialog; display only, distinct from the per-order-type EST estimates (024)')
ON CONFLICT (version) DO NOTHING;
