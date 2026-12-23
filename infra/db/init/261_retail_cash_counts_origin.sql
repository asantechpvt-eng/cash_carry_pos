-- 261: Till session origin (owner Dec 24, 2026): "live ka till
-- session aur offline ka till session alag hi rehna chahiye,
-- lekin offline app mein live wale till session ka record
-- nazar aana chahiye aur live mein offline ka Counter History
-- mein."
--
-- A counter's session bucket (retail_cash_counts, one counter +
-- one business date) gains an origin: 'live' for sessions run
-- on the live till, 'offline' for sessions run on the offline
-- main and received by sync. Until now an offline session open
-- or close MERGED into the live bucket for the same counter
-- and date (the float/count of one overwrote the other). From
-- this migration the two are separate rows: each side's own
-- session logic (open, close, drawer expected, float carry)
-- only ever touches its own origin's bucket, and listings
-- (Counter History, Day Close) show both, tagged by origin.
--
-- Existing rows are all 'live' by default: on the live
-- database every historical bucket was managed as the live
-- bucket; on an offline computer the sync worker relabels its
-- own locally created buckets (see sync-worker) the same way
-- migration 260 handles invoice series.
ALTER TABLE retail_cash_counts
  ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'live'
  CHECK (origin IN ('live', 'offline'));

CREATE INDEX IF NOT EXISTS retail_cash_counts_origin_idx
  ON retail_cash_counts (tenant_id, business_date, counter_no, origin);

INSERT INTO _meta.schema_version (version, description)
VALUES (261, 'Retail cash counts origin: live and offline till sessions are separate buckets, cross-visible in Counter History (owner Dec 24)')
ON CONFLICT (version) DO NOTHING;
