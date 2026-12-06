-- ============================================================================
-- AsanTech POS — 012: Menu item photos
-- ============================================================================
-- Builds on 001–011. One small, additive change:
--
--   menu_items.image_url — nullable photo reference for an item. It holds
--   either an external http(s) image URL (set by the tenant) or the path
--   of an uploaded photo served by the app itself:
--     /api/media/<tenant_id>/<unguessable-random-filename>
--   Uploaded files live on the app's persistent media volume, namespaced
--   per tenant; menu_items only ever stores the reference. NULL = no
--   photo (the till falls back to the colored initial tile). No RLS
--   change — menu_items already carries the tenant isolation policy.

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS image_url text;

INSERT INTO _meta.schema_version (version, description)
VALUES (12, 'Menu item photos: menu_items.image_url (uploaded photo path or external URL; NULL = initial-tile fallback)')
ON CONFLICT (version) DO NOTHING;
