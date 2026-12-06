-- =====================================================================
-- Trading day = calendar day (owner decision Oct 21, 2026)
-- ---------------------------------------------------------------------
-- The product's trading-day rule changed from the 04:00 Asia/Karachi
-- boundary to MIDNIGHT: an order belongs to the Karachi calendar date
-- of its created_at ("jo date, wohi din"). The app code now stamps
-- and derives days with the new rule everywhere (lib/reports.ts
-- tradingDayOf, lib/orders-board.ts TRADING_DAY_SQL,
-- lib/notification-kinds.ts tradingDayOf, and every derived copy).
--
-- This script re-derives the ONE stored day stamp that history is
-- read through: orders.trading_day. It is IDEMPOTENT (a second run
-- changes nothing) and runs in ONE transaction — any failure rolls
-- everything back.
--
-- Deliberately NOT touched (operational records, not derived stamps):
--   * order_counters / token_counters — printed order/token numbers
--     are immutable; a day-merge would renumber paper already handed
--     to customers. New days simply start their own counter rows.
--   * rider_settlements.trading_day — settlements already made stay
--     booked to the day they were settled for.
--   * journal_entries.trading_day — posted accounting history; the
--     books are never rewritten after posting.
--
-- App-written rows stamped under the old rule with a created_at in
-- the 00:00–03:59 PKT band sit exactly ONE day behind their calendar
-- date and move one day FORWARD. (Hand-made test fixtures can
-- disagree in either direction; the re-derive handles both.) The
-- update runs in two phases so it can never transiently collide on
-- UNIQUE (tenant_id, branch_id, trading_day, order_number):
--   phase 1 parks every disagreeing row a century ahead (a uniform
--           shift — the parked set keeps its internal uniqueness and
--           cannot touch any real day);
--   phase 2 lands each parked row on its true calendar date.
--
-- NUMBER SHARING (read this before running): when two old-rule days
-- merge into one calendar day, an early-morning order can carry the
-- same order_number as an order already stamped on its target day —
-- its number came from the previous day's counter, the other from
-- the target day's own counter. Staging proved this is real, not
-- theoretical (26 rows, incl. 1 in staging KKR: order #3 stamped
-- Oct 18, created Oct 19 00:xx, while Oct 19 has its own #3).
-- Printed numbers can NEVER change (they are on paper already
-- handed to customers), so the merge necessarily retires the
-- backstop UNIQUE (tenant_id, branch_id, trading_day, order_number)
-- on orders and replaces it with a plain index on the same columns.
-- Forward uniqueness is unaffected in practice: new numbers are
-- allocated by the order_counters row update inside the creation
-- transaction, which serialises per (tenant, branch, day) — two
-- orders for the same day cannot take the same number.
-- STEP 0 lists the rows that will share a day+number after the
-- merge, for the record. It no longer blocks the run.
-- =====================================================================

-- STEP 0 — post-merge day+number sharing report (informational)
SELECT m.tenant_id, m.branch_id, m.order_number,
       m.trading_day AS from_day,
       (m.created_at AT TIME ZONE 'Asia/Karachi')::date AS to_day,
       count(*) AS static_conflicts
  FROM orders m
  JOIN orders s
    ON s.tenant_id = m.tenant_id
   AND s.branch_id = m.branch_id
   AND s.trading_day = (m.created_at AT TIME ZONE 'Asia/Karachi')::date
   AND s.order_number = m.order_number
   AND s.trading_day = (s.created_at AT TIME ZONE 'Asia/Karachi')::date
 WHERE m.trading_day <> (m.created_at AT TIME ZONE 'Asia/Karachi')::date
 GROUP BY 1, 2, 3, 4, 5;

-- STEP 1 — constraint swap + recompute (one transaction)
BEGIN;

-- The backstop unique retires (see NUMBER SHARING above); the plain
-- index keeps every day+number lookup exactly as fast.
ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS orders_tenant_id_branch_id_trading_day_order_number_key;
CREATE INDEX IF NOT EXISTS orders_tenant_branch_day_number_idx
  ON orders (tenant_id, branch_id, trading_day, order_number);

-- Phase 1: park every disagreeing row a century ahead.
UPDATE orders
   SET trading_day = trading_day + 36500
 WHERE trading_day <> (created_at AT TIME ZONE 'Asia/Karachi')::date;

-- Phase 2: land each parked row on its calendar date.
UPDATE orders
   SET trading_day = (created_at AT TIME ZONE 'Asia/Karachi')::date
 WHERE trading_day > DATE '2100-01-01';

-- Post-condition inside the same transaction: no row may disagree
-- with the calendar-day rule. Raises (and rolls back) otherwise.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM orders
     WHERE trading_day <> (created_at AT TIME ZONE 'Asia/Karachi')::date
  ) THEN
    RAISE EXCEPTION 'trading_day recompute incomplete — rolling back';
  END IF;
END $$;

COMMIT;
