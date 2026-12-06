-- Phase 6 SQL assertions (run as pos_app, RLS active).
-- psql variables: :'tenant_a' :'tenant_b' :'rider_a'
\set QUIET on
\pset footer off
SELECT set_config('app.tenant_id', :'tenant_a', false) AS ctx_a;

-- S1: migration 007 shape present (pos_app has no _meta access, so
-- this checks the v7 surface: new tables + new orders columns).
SELECT CASE WHEN (
    SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'orders'
       AND column_name IN ('bill_requested', 'delivery_fee_paisa', 'delivery_address')
  ) = 3 AND (
    SELECT count(*) FROM information_schema.tables
     WHERE table_name IN ('delivery_assignments', 'rider_settlements')
  ) = 2
  THEN 'PASS S1 migration 007 shape present (tables + order columns)'
  ELSE 'FAIL S1 migration 007 shape present (tables + order columns)' END AS result;

-- S2: RLS enabled on both new tables.
SELECT CASE WHEN (
    SELECT count(*) FROM pg_class
     WHERE relname IN ('delivery_assignments', 'rider_settlements') AND relrowsecurity
  ) = 2
  THEN 'PASS S2 RLS enabled on delivery_assignments + rider_settlements'
  ELSE 'FAIL S2 RLS enabled on delivery_assignments + rider_settlements' END AS result;

-- S3: the settled snapshot equals figures re-derived from raw rows:
-- delivered count from assignments, COD from cash payments on those
-- orders, fees = count x snapshot rate, net = cod - fees.
WITH s AS (
  SELECT * FROM rider_settlements
   WHERE rider_user_id = :'rider_a'::uuid
   ORDER BY settled_at DESC LIMIT 1
),
recomputed AS (
  -- Delivered count and COD are computed INDEPENDENTLY, exactly like
  -- lib/delivery.computeRiderDay: an unpaid delivered order counts as
  -- delivered but contributes no COD.
  SELECT
    (SELECT count(DISTINCT a.order_id)::int
       FROM delivery_assignments a
       JOIN orders o ON o.id = a.order_id
      WHERE a.rider_user_id = s.rider_user_id AND a.status = 'delivered'
        AND o.branch_id = s.branch_id AND o.trading_day = s.trading_day) AS delivered,
    (SELECT COALESCE(sum(op.amount_paisa), 0)::int
       FROM delivery_assignments a
       JOIN orders o ON o.id = a.order_id AND o.status = 'paid'
       JOIN order_payments op ON op.order_id = o.id
       JOIN payment_methods pm ON pm.id = op.payment_method_id AND pm.type = 'cash'
      WHERE a.rider_user_id = s.rider_user_id AND a.status = 'delivered'
        AND o.branch_id = s.branch_id AND o.trading_day = s.trading_day) AS cod
  FROM s
)
SELECT CASE WHEN EXISTS (
    SELECT 1 FROM s, recomputed r
     WHERE s.delivered_count = r.delivered
       AND s.cod_cash_paisa = r.cod
       AND s.fees_earned_paisa = s.delivered_count * s.rider_fee_paisa
       AND s.net_payable_paisa = s.cod_cash_paisa - s.fees_earned_paisa
       AND s.status = 'settled' AND s.settled_by IS NOT NULL
  )
  THEN 'PASS S3 settlement snapshot == raw SQL (count, COD cash, fees, net)'
  ELSE 'FAIL S3 settlement snapshot == raw SQL (count, COD cash, fees, net)' END AS result;

-- S4: invariant — no order has more than one ACTIVE assignment.
SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM delivery_assignments
     WHERE status IN ('assigned', 'picked_up')
     GROUP BY order_id HAVING count(*) > 1
  )
  THEN 'PASS S4 at most one active assignment per order'
  ELSE 'FAIL S4 at most one active assignment per order' END AS result;

-- S5: lifecycle timestamps are never missing for their status.
SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM delivery_assignments
     WHERE (status = 'picked_up' AND picked_up_at IS NULL)
        OR (status = 'delivered' AND (picked_up_at IS NULL OR delivered_at IS NULL))
        OR (status = 'returned' AND returned_at IS NULL)
  )
  THEN 'PASS S5 lifecycle timestamps complete for every status'
  ELSE 'FAIL S5 lifecycle timestamps complete for every status' END AS result;

-- S6: every delivery order of the suite carries the Rs 150 fee snapshot
-- (delivery type did not exist before this phase, so ALL of tenant A's
-- delivery orders came from the suite's fee window).
SELECT CASE WHEN (
    SELECT count(*) FROM orders WHERE type = 'delivery'
  ) >= 4 AND NOT EXISTS (
    SELECT 1 FROM orders WHERE type = 'delivery' AND delivery_fee_paisa <> 15000
  )
  THEN 'PASS S6 all delivery orders carry the 15000 fee snapshot'
  ELSE 'FAIL S6 all delivery orders carry the 15000 fee snapshot' END AS result;

-- S7: a table order went to the kitchen in TWO rounds (waiter flow):
-- some dine-in order with a table has tickets at rounds 1 and 2.
SELECT CASE WHEN EXISTS (
    SELECT 1 FROM orders o
     WHERE o.table_id IS NOT NULL AND o.type = 'dine_in'
       AND EXISTS (SELECT 1 FROM kot_tickets t WHERE t.order_id = o.id AND t.kot_round = 1)
       AND EXISTS (SELECT 1 FROM kot_tickets t WHERE t.order_id = o.id AND t.kot_round = 2)
  )
  THEN 'PASS S7 waiter table order has KOT rounds 1 + 2'
  ELSE 'FAIL S7 waiter table order has KOT rounds 1 + 2' END AS result;

-- S8: a bill was requested somewhere in tenant A (flag persisted).
SELECT CASE WHEN EXISTS (SELECT 1 FROM orders WHERE bill_requested)
  THEN 'PASS S8 bill_requested persisted on an order'
  ELSE 'FAIL S8 bill_requested persisted on an order' END AS result;

-- ---- tenant B context: sees none of it ------------------------------------
SELECT set_config('app.tenant_id', :'tenant_b', false) AS ctx_b;
SELECT CASE WHEN (SELECT count(*) FROM delivery_assignments) = 0
   AND (SELECT count(*) FROM rider_settlements) = 0
   AND (SELECT count(*) FROM orders WHERE type = 'delivery') = 0
  THEN 'PASS S9 tenant B context: 0 assignments / settlements / delivery orders'
  ELSE 'FAIL S9 tenant B context: 0 assignments / settlements / delivery orders' END AS result;
