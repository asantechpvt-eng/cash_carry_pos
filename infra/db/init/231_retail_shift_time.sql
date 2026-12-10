-- ============================================================================
-- AsanTech POS — 231: Shift time 07:00 AM to 03:00 AM (owner Dec 10, 2026)
-- ============================================================================
-- Owner: "shift time 07 am to 03 am krna hai" — the shift runs
-- 07:00 AM to 03:00 AM next morning (Asia/Karachi); sales after
-- midnight up to 03:00 stay in the same shift, the 03:00-07:00 gap
-- belongs to the upcoming shift. Attribution is computed at read
-- time from row timestamps + these settings (lib/retail-shift-time);
-- historical rows are never rewritten.
--
-- Columns are text 'HH:MM' with the owner defaults, so every
-- existing tenant_settings row reads 07:00 / 03:00 immediately.
-- ============================================================================

ALTER TABLE tenant_settings
  ADD COLUMN IF NOT EXISTS retail_shift_start_time text NOT NULL DEFAULT '07:00',
  ADD COLUMN IF NOT EXISTS retail_shift_end_time   text NOT NULL DEFAULT '03:00';

INSERT INTO _meta.schema_version (version, description)
VALUES (231, 'Shift time settings retail_shift_start_time 07:00 / retail_shift_end_time 03:00 on tenant_settings; shift-date attribution computed from timestamps (owner Dec 10)')
ON CONFLICT (version) DO NOTHING;
