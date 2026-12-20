-- AsanTech POS — 254: F8 shows all bill items' profit by default
-- ============================================================================
-- Owner Dec 20, 2026: "F8 se all items profit jama ho kar show ho
-- by default".
--
-- 253 added the owner toggle defaulting OFF (selected item). The
-- owner now wants ON as the default. The column becomes nullable:
-- NULL (never set) reads ON, an explicit saved false stays OFF,
-- so an owner who switched it OFF keeps selected-item profit.
-- Existing false rows are the old 253 default (the toggle shipped
-- the same day, feed unpublished), so they become NULL = default ON.
-- ============================================================================

ALTER TABLE tenant_settings
  ALTER COLUMN retail_f8_all_items_profit_enabled DROP NOT NULL,
  ALTER COLUMN retail_f8_all_items_profit_enabled SET DEFAULT true;

UPDATE tenant_settings
   SET retail_f8_all_items_profit_enabled = NULL
 WHERE retail_f8_all_items_profit_enabled = false;

INSERT INTO _meta.schema_version (version, description)
VALUES (254, 'F8 profit default ON (owner Dec 20): unset = profit of all bill items, explicit OFF = selected item')
ON CONFLICT (version) DO NOTHING;
