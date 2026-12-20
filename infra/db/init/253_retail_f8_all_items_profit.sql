-- AsanTech POS — 253: F8 profit scope is an owner setting
-- ============================================================================
-- Owner Dec 20, 2026: "F8 per item profit, Settings mein owner
-- on/off option add karo, on ho to F8 se all items ka profit
-- nazar aaye".
--
-- New tenant_settings flag, OFF by default (today's behaviour
-- unchanged): while OFF, F8 shows the SELECTED item's profit.
-- The owner can switch it ON in Settings -> Counter Behaviour;
-- then F8 shows the profit of ALL items on the bill. Only the
-- owner can change it (server-enforced). The profit figures
-- themselves use the existing locked formulas either way.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_f8_all_items_profit_enabled boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (253, 'F8 profit scope setting (owner Dec 20): owner toggle default OFF = selected item profit, ON = profit of all bill items')
ON CONFLICT (version) DO NOTHING;
