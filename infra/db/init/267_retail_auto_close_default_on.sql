-- ============================================================================
-- AsanTech POS — 267: Auto Close default ON + pending-day auto close
-- (owner Dec 31, 2026)
-- ============================================================================
-- 266 added Shift Auto Close as an owner Settings choice with
-- default OFF. The owner's final order (Dec 31, 2026) reverses
-- the default: Auto Close is ON unless the owner himself turns
-- it OFF in Settings.
--   * The column default becomes true.
--   * Every existing tenant_settings row is set to true — up to
--     now nobody has changed this setting themselves (266 shipped
--     the same day), so no owner's own OFF choice is overwritten.
--     From 267 on, an explicit OFF saved in Settings stays OFF:
--     nothing in this migration (or any later one) flips it back.
-- A pending DAY now auto-closes too: when every shift of a past
-- day is closed but the day itself is still pending (a selling
-- bucket that never had a session row, or a day with money
-- activity but no session at all), the sweep writes that day's
-- counted close at its own expected figure. The row that closes
-- a DAY (as opposed to a shift) is stamped day_auto_closed, so
-- the Daily Closing Report can tell a day close from a shift
-- close and tag both "Auto closed" (auto_closed is set as well).
-- ============================================================================

ALTER TABLE tenant_settings
  ALTER COLUMN retail_shift_auto_close_enabled SET DEFAULT true;

UPDATE tenant_settings
   SET retail_shift_auto_close_enabled = true
 WHERE retail_shift_auto_close_enabled IS DISTINCT FROM true;

ALTER TABLE retail_cash_counts
  ADD COLUMN IF NOT EXISTS day_auto_closed boolean NOT NULL DEFAULT false;

INSERT INTO _meta.schema_version (version, description)
VALUES (267, 'Auto Close default ON (tenant_settings.retail_shift_auto_close_enabled default true, existing rows true) + retail_cash_counts.day_auto_closed tag for pending-day auto close')
ON CONFLICT (version) DO NOTHING;
