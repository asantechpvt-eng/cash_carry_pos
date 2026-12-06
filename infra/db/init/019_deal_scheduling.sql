-- ============================================================================
-- AsanTech POS — 019: Deal scheduling + channel targeting
-- ============================================================================
-- Builds on 001–017. Deals (003) gain a real schedule and a channel:
--
--   valid_from / valid_to — were timestamptz (stored since 003 but
--     NEVER read by any order path — only is_active was checked).
--     They become DATEs (Asia/Karachi calendar days): a deal is valid
--     ON its valid_from day and ON its valid_to day, all day.
--   weekdays — NEW smallint bitmask, Mon=1 Tue=2 Wed=4 Thu=8 Fri=16
--     Sat=32 Sun=64; NULL = every day. Replaces valid_days (the 003
--     smallint[] in Postgres day-of-week numbering, 0=Sun..6=Sat),
--     which is converted below and dropped.
--   time_from / time_to — NEW daily time window (TIME, Karachi wall
--     clock); both NULL = all day. Same-day windows only: time_to
--     must be after time_from (overnight windows are not supported).
--   applies_to — NEW: 'all' (default) | 'till' (counter till + waiter
--     app) | 'storefront' (online store only).
--
-- Every column is nullable/defaulted, so a deal with no schedule set
-- behaves EXACTLY as before this migration (always valid, every
-- channel) — enforcement lives in the app (the billing package's deal
-- schedule helpers, used by the one order path), not in the schema.
--
-- Conversion of existing rows: at the time of writing, production
-- carries no deals and staging's deals all have NULL windows, but the
-- conversion is written to be correct regardless: a stored timestamp
-- window becomes its Karachi calendar dates; a stored valid_days
-- array becomes the equivalent bitmask. (The old columns were never
-- enforced, so no order in history was ever priced by them.)
-- ============================================================================

-- 1) Date window: timestamptz -> date (Asia/Karachi calendar day).
ALTER TABLE deals DROP CONSTRAINT IF EXISTS deals_check;
ALTER TABLE deals
    ALTER COLUMN valid_from TYPE date
        USING (valid_from AT TIME ZONE 'Asia/Karachi')::date,
    ALTER COLUMN valid_to TYPE date
        USING (valid_to AT TIME ZONE 'Asia/Karachi')::date;
-- A one-day deal (valid_to = valid_from) is legitimate now that the
-- bounds are whole days, so the window check is >=, not >.
ALTER TABLE deals ADD CONSTRAINT deals_valid_window_check
    CHECK (valid_from IS NULL OR valid_to IS NULL OR valid_to >= valid_from);

-- 2) Weekdays: valid_days (0=Sun..6=Sat) -> bitmask (Mon=1..Sun=64).
ALTER TABLE deals ADD COLUMN weekdays smallint;
UPDATE deals
   SET weekdays = (
           SELECT sum(CASE d WHEN 0 THEN 64 WHEN 1 THEN 1 WHEN 2 THEN 2
                             WHEN 3 THEN 4 WHEN 4 THEN 8 WHEN 5 THEN 16
                             WHEN 6 THEN 32 END)::smallint
             FROM unnest(valid_days) AS d
       )
 WHERE valid_days IS NOT NULL;
ALTER TABLE deals ADD CONSTRAINT deals_weekdays_check
    CHECK (weekdays IS NULL OR (weekdays BETWEEN 1 AND 127));
ALTER TABLE deals DROP CONSTRAINT IF EXISTS deals_valid_days_check;
ALTER TABLE deals DROP COLUMN valid_days;

-- 3) Daily time window + channel.
ALTER TABLE deals ADD COLUMN time_from time;
ALTER TABLE deals ADD COLUMN time_to time;
ALTER TABLE deals ADD CONSTRAINT deals_time_window_check
    CHECK (time_from IS NULL OR time_to IS NULL OR time_to > time_from);
ALTER TABLE deals ADD COLUMN applies_to text NOT NULL DEFAULT 'all';
ALTER TABLE deals ADD CONSTRAINT deals_applies_to_check
    CHECK (applies_to IN ('all', 'till', 'storefront'));

INSERT INTO _meta.schema_version (version, description)
VALUES (19, 'Deal scheduling + channel targeting: deals.valid_from/valid_to become DATEs, valid_days replaced by weekdays bitmask (Mon=1..Sun=64), new time_from/time_to daily window and applies_to channel (all/till/storefront); NULL schedule = always valid on every channel, exactly as before')
ON CONFLICT (version) DO NOTHING;
