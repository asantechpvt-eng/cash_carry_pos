-- ============================================================================
-- AsanTech POS — 018: Urdu item names + receipt language
-- ============================================================================
-- Builds on 001–017. Two small, additive changes for bilingual printing
-- (Phoenix parity): a restaurant can give every menu item an Urdu name
-- and choose the language printed item names use on receipts.
--
--   menu_items.name_ur — nullable Urdu name for the item. NULL = the
--   item prints with its English name in every receipt language. No RLS
--   change — menu_items already carries the tenant isolation policy.
--
--   tenant_settings.receipt_language — 'english' (default) | 'urdu' |
--   'both'. The receipt payload reads it per order:
--     english — item lines print exactly as before (this migration's
--               default, so every existing tenant is untouched);
--     urdu    — an item with an Urdu name prints that name, items
--               without one fall back to English;
--     both    — the English line prints as today, with the Urdu name
--               beneath it when the item has one.
--   Existing settings rows take the column default; tenants without a
--   settings row are served the same default by the settings API.

ALTER TABLE menu_items
    ADD COLUMN IF NOT EXISTS name_ur text;

ALTER TABLE tenant_settings
    ADD COLUMN IF NOT EXISTS receipt_language text NOT NULL DEFAULT 'english'
        CHECK (receipt_language IN ('english', 'urdu', 'both'));

INSERT INTO _meta.schema_version (version, description)
VALUES (18, 'Urdu item names + receipt language: menu_items.name_ur (nullable; NULL prints English), tenant_settings.receipt_language english|urdu|both (default english — printed receipts unchanged for existing tenants)')
ON CONFLICT (version) DO NOTHING;
