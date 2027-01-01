-- ============================================================================
-- AsanTech POS — 269: Out-of-stock popup ON/OFF (owner Jan 1, 2027)
-- ============================================================================
-- The Yes/No popup that asks before a short-stock item is punched
-- (and the matching completion-time confirm in Warn mode) becomes
-- the owner's own Settings choice:
--   retail_negative_stock_popup_enabled boolean NOT NULL DEFAULT false
--   * false (default, owner Jan 1 2027) — no popup anywhere: a
--     short-stock item is added straight away and the sale
--     completes without asking (the stock still goes honestly
--     negative and the shortfall is still recorded on the sale).
--   * true — the popup asks first, exactly as before the switch
--     existed; the owner turns it ON in Settings when he wants it.
-- Block mode is NOT a popup and is untouched: Block still refuses
-- the item outright.
-- One new fixed tenant_settings column, following the counter
-- settings pattern (187/190). No other table changes.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_negative_stock_popup_enabled boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (269, 'Out-of-stock popup ON/OFF: tenant_settings.retail_negative_stock_popup_enabled (default false = short-stock items add directly with no popup, owner Jan 1 2027; true = popup asks first, owner turns it ON in Settings); Block mode still refuses')
ON CONFLICT (version) DO NOTHING;
