-- Phase 8 SQL assertions (run as pos_app, RLS active, tenant A context).
-- psql variables: :'tenant_a' :'tenant_b' :'branch_id' :'k1_id'
--   :'k2_id' :'k4_id' :'top_id' :'grill_id' :'bar_id'
--   :'online_order_id' :'rejected_order_id'
--   :'kp_grill_ack' :'kp_grill_ready' :'kp_bar_ack'  (report averages
--   as text, 'null' when the report had none)
\set QUIET on
\pset footer off
SELECT set_config('app.tenant_id', :'tenant_a', false) AS ctx_a;

-- S1: migration 009 shape — new orders columns, the status CHECK now
-- admits 'rejected', storefront_settings exists, and the definer
-- function is present (pos_app has no _meta access, so the surface is
-- checked through information_schema / pg_proc).
SELECT CASE WHEN (
    SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'orders'
       AND column_name IN ('source', 'online_status', 'online_reject_reason', 'online_note')
  ) = 4 AND (
    SELECT count(*) FROM information_schema.tables
     WHERE table_name = 'storefront_settings'
  ) = 1 AND (
    SELECT pg_get_constraintdef(oid) FROM pg_constraint
     WHERE conrelid = 'orders'::regclass AND conname = 'orders_status_check'
  ) LIKE '%''rejected''%' AND (
    SELECT count(*) FROM pg_proc WHERE proname = 'storefront_lookup'
  ) = 1
  THEN 'PASS S1 migration 009 shape (orders cols + rejected in CHECK + storefront_settings + storefront_lookup)'
  ELSE 'FAIL S1 migration 009 shape (orders cols + rejected in CHECK + storefront_settings + storefront_lookup)' END AS result;

-- S2: RLS is enabled on storefront_settings.
SELECT CASE WHEN (
    SELECT relrowsecurity FROM pg_class WHERE relname = 'storefront_settings'
  )
  THEN 'PASS S2 RLS enabled on storefront_settings'
  ELSE 'FAIL S2 RLS enabled on storefront_settings' END AS result;

-- S3: source backfill — no order created by a waiter-role user is left
-- as 'pos', and at least one historical order did get 'waiter'
-- (Phase 6 fixture orders exist on staging).
SELECT CASE WHEN
    (SELECT count(*) FROM orders o
       JOIN users u ON u.id = o.created_by
       JOIN roles r ON r.id = u.role_id
      WHERE lower(r.name) LIKE 'waiter%' AND o.source <> 'waiter') = 0
    AND (SELECT count(*) FROM orders WHERE source = 'waiter') >= 1
  THEN 'PASS S3 backfill: waiter-role creators are source=waiter, none left behind'
  ELSE 'FAIL S3 backfill: waiter-role creators are source=waiter, none left behind' END AS result;

-- S4: the accepted online order — source/acceptance/status, tickets
-- exist (created at acceptance), stored decomposition identity holds
-- (subtotal - discount + service + tax + delivery = grand), fee 15000.
SELECT CASE WHEN
    (SELECT source || '/' || online_status || '/' || status FROM orders WHERE id = :'online_order_id'::uuid) = 'online/accepted/paid'
    AND (SELECT count(*) FROM kot_tickets WHERE order_id = :'online_order_id'::uuid) >= 1
    AND (SELECT subtotal_paisa - discount_total_paisa + service_total_paisa + tax_total_paisa + delivery_fee_paisa
           FROM orders WHERE id = :'online_order_id'::uuid)
        = (SELECT grand_total_paisa FROM orders WHERE id = :'online_order_id'::uuid)
    AND (SELECT delivery_fee_paisa FROM orders WHERE id = :'online_order_id'::uuid) = 15000
  THEN 'PASS S4 accepted online order: online/accepted/paid, tickets exist, totals decompose exactly, fee 15000'
  ELSE 'FAIL S4 accepted online order: online/accepted/paid, tickets exist, totals decompose exactly, fee 15000' END AS result;

-- S5: the rejected online order — terminal, reasoned, ticket-free,
-- and its amount is nowhere in the branch's paid sums.
SELECT CASE WHEN
    (SELECT status || '/' || online_status FROM orders WHERE id = :'rejected_order_id'::uuid) = 'rejected/rejected'
    AND (SELECT online_reject_reason FROM orders WHERE id = :'rejected_order_id'::uuid) = 'P8 test rejection'
    AND (SELECT count(*) FROM kot_tickets WHERE order_id = :'rejected_order_id'::uuid) = 0
    AND (SELECT count(*) FROM order_payments WHERE order_id = :'rejected_order_id'::uuid) = 0
  THEN 'PASS S5 rejected order: rejected/rejected with reason, zero tickets, zero payments'
  ELSE 'FAIL S5 rejected order: rejected/rejected with reason, zero tickets, zero payments' END AS result;

-- S6: the Rs 602 acceptance order stayed a plain POS order.
SELECT CASE WHEN
    (SELECT source || '/' || online_status || '/' || status || '/' || grand_total_paisa
       FROM orders WHERE id = :'k1_id'::uuid) = 'pos/accepted/paid/60200'
  THEN 'PASS S6 K1: source=pos, online_status=accepted, paid, 60200'
  ELSE 'FAIL S6 K1: source=pos, online_status=accepted, paid, 60200' END AS result;

-- S7: voids audit raw truth for the fixture branch: exactly two void
-- rows — the refund (44500) and the void (46800) — with approver set.
SELECT CASE WHEN
    (SELECT count(*) FROM order_voids v JOIN orders o ON o.id = v.order_id
      WHERE o.branch_id = :'branch_id'::uuid) = 2
    AND (SELECT amount_paisa FROM order_voids WHERE order_id = :'k2_id'::uuid AND kind = 'refund') = 44500
    AND (SELECT amount_paisa FROM order_voids WHERE order_id = :'k4_id'::uuid AND kind = 'void') = 46800
    AND (SELECT count(*) FROM order_voids v JOIN orders o ON o.id = v.order_id
          WHERE o.branch_id = :'branch_id'::uuid AND v.approved_by IS NOT NULL) = 2
  THEN 'PASS S7 raw voids: exactly refund 44500 + void 46800 in the fixture branch, both approved'
  ELSE 'FAIL S7 raw voids: exactly refund 44500 + void 46800 in the fixture branch, both approved' END AS result;

-- S8: tax identity at the data level — the sum of the tax_breakdown
-- snapshots over the branch's paid orders equals the sum of their
-- stored tax totals (the Tax Collected report reads the snapshots).
SELECT CASE WHEN
    (SELECT COALESCE(sum((e->>'tax_paisa')::int), 0)
       FROM orders o, jsonb_array_elements(o.tax_breakdown) e
      WHERE o.branch_id = :'branch_id'::uuid AND o.status = 'paid')
    = (SELECT COALESCE(sum(tax_total_paisa), 0) FROM orders
        WHERE branch_id = :'branch_id'::uuid AND status = 'paid')
  THEN 'PASS S8 tax snapshots sum == stored tax totals over paid fixture orders'
  ELSE 'FAIL S8 tax snapshots sum == stored tax totals over paid fixture orders' END AS result;

-- S9: kitchen averages recomputed from the raw kot_tickets timestamps
-- for the fixture stations match the report's figures within 2s
-- (the report includes all of the branch's tickets at those stations;
-- 'null' report values are skipped).
SELECT CASE WHEN
    (:'kp_grill_ack' = 'null' OR abs(
       (SELECT round(avg(EXTRACT(EPOCH FROM (acknowledged_at - created_at)))::numeric, 1)
          FROM kot_tickets WHERE branch_id = :'branch_id'::uuid AND station_id = :'grill_id'::uuid)
       - :'kp_grill_ack'::numeric) <= 2)
    AND (:'kp_grill_ready' = 'null' OR abs(
       (SELECT round(avg(EXTRACT(EPOCH FROM (ready_at - created_at)))::numeric, 1)
          FROM kot_tickets WHERE branch_id = :'branch_id'::uuid AND station_id = :'grill_id'::uuid)
       - :'kp_grill_ready'::numeric) <= 2)
    AND (:'kp_bar_ack' = 'null' OR abs(
       (SELECT round(avg(EXTRACT(EPOCH FROM (acknowledged_at - created_at)))::numeric, 1)
          FROM kot_tickets WHERE branch_id = :'branch_id'::uuid AND station_id = :'bar_id'::uuid)
       - :'kp_bar_ack'::numeric) <= 2)
  THEN 'PASS S9 kitchen averages recomputed from raw timestamps match the report within 2s'
  ELSE 'FAIL S9 kitchen averages recomputed from raw timestamps match the report within 2s' END AS result;

-- S10: customer dedupe — exactly one record owns the online buyer's
-- normalized phone (this run's, passed in as :'online_phone'), and
-- the Top Spender's paid total IN THIS RUN'S BRANCH is exact. (The
-- customer row itself is shared across suite runs by design — the
-- till's create returns the existing record for a known phone — so
-- the sum is branch-scoped to stay run-independent.)
SELECT CASE WHEN
    (SELECT count(*) FROM customers WHERE phone_normalized = :'online_phone') = 1
    AND (SELECT COALESCE(sum(grand_total_paisa), 0) FROM orders
          WHERE customer_id = :'top_id'::uuid AND status = 'paid'
            AND branch_id = :'branch_id'::uuid) = 114900
  THEN 'PASS S10 one customer per normalized phone; Top Spender paid total 114900'
  ELSE 'FAIL S10 one customer per normalized phone; Top Spender paid total 114900' END AS result;

-- S11: storefront settings under RLS — tenant A sees exactly its row.
SELECT CASE WHEN
    (SELECT count(*) FROM storefront_settings WHERE tenant_id = :'tenant_a'::uuid AND enabled) = 1
  THEN 'PASS S11 storefront_settings visible under its own tenant context (enabled)'
  ELSE 'FAIL S11 storefront_settings visible under its own tenant context (enabled)' END AS result;

-- S12: end-of-suite marker (the runner greps for this line).
SELECT 'PASS S12 phase8 SQL assertions ran to completion' AS result;
