-- Phase 7 SQL assertions (run as pos_app, RLS active).
-- psql variables: :'tenant_a' :'tenant_b' :'branch_id' :'sale1_id'
--   :'mystery_order_id' :'mystery_item_id' :'offline_order_id'
--   :'voided_order_id' :'count_id' :'bun_id' :'chicken_id' :'milk_id'
--   :'mango_id' :'potato_id' :'fries_id'
\set QUIET on
\pset footer off
SELECT set_config('app.tenant_id', :'tenant_a', false) AS ctx_a;

-- S1: migration 008 shape present (pos_app has no _meta access, so
-- this checks the v8 surface: six new tables + the orders column).
SELECT CASE WHEN (
    SELECT count(*) FROM information_schema.tables
     WHERE table_name IN ('ingredients', 'recipes', 'recipe_lines',
                          'stock_movements', 'stock_counts', 'stock_count_lines')
  ) = 6 AND (
    SELECT count(*) FROM information_schema.columns
     WHERE table_name = 'orders' AND column_name = 'inventory_unmapped'
  ) = 1
  THEN 'PASS S1 migration 008 shape present (6 tables + orders.inventory_unmapped)'
  ELSE 'FAIL S1 migration 008 shape present (6 tables + orders.inventory_unmapped)' END AS result;

-- S2: RLS enabled on all six new tables.
SELECT CASE WHEN (
    SELECT count(*) FROM pg_class
     WHERE relname IN ('ingredients', 'recipes', 'recipe_lines',
                       'stock_movements', 'stock_counts', 'stock_count_lines')
       AND relrowsecurity
  ) = 6
  THEN 'PASS S2 RLS enabled on all Phase 7 tables'
  ELSE 'FAIL S2 RLS enabled on all Phase 7 tables' END AS result;

-- S3: THE LEDGER IS THE TRUTH — raw SUM(movements) per ingredient on
-- the fixture branch equals the exact final figures the HTTP suite
-- asserted through the API (after sales, offline sync, wastage,
-- refund and the closed count's variance posting).
SELECT CASE WHEN
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE branch_id = :'branch_id'::uuid AND ingredient_id = :'bun_id'::uuid) = 18 AND
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE branch_id = :'branch_id'::uuid AND ingredient_id = :'chicken_id'::uuid) = 4550 AND
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE branch_id = :'branch_id'::uuid AND ingredient_id = :'milk_id'::uuid) = 3000 AND
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE branch_id = :'branch_id'::uuid AND ingredient_id = :'mango_id'::uuid) = 1000 AND
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE branch_id = :'branch_id'::uuid AND ingredient_id = :'potato_id'::uuid) = 3480
  THEN 'PASS S3 ledger SUM == API stock for every fixture ingredient (18 / 4550 / 3000 / 1000 / 3480)'
  ELSE 'FAIL S3 ledger SUM == API stock for every fixture ingredient (18 / 4550 / 3000 / 1000 / 3480)' END AS result;

-- S4: sale 1 — exactly 4 deduction movements and 4 reversal movements,
-- every reversal references its void row, and per ingredient the two
-- sets cancel to zero.
SELECT CASE WHEN
    (SELECT count(*) FROM stock_movements WHERE order_id = :'sale1_id'::uuid AND kind = 'deduction') = 4 AND
    (SELECT count(*) FROM stock_movements WHERE order_id = :'sale1_id'::uuid AND kind = 'reversal') = 4 AND
    (SELECT count(*) FROM stock_movements WHERE order_id = :'sale1_id'::uuid AND kind = 'reversal' AND order_void_id IS NULL) = 0 AND
    (SELECT count(*) FROM (
       SELECT ingredient_id FROM stock_movements WHERE order_id = :'sale1_id'::uuid
        GROUP BY ingredient_id HAVING SUM(qty_delta) <> 0
     ) z) = 0
  THEN 'PASS S4 sale 1: 4 deductions + 4 reversals (void-referenced), netting to zero per ingredient'
  ELSE 'FAIL S4 sale 1: 4 deductions + 4 reversals (void-referenced), netting to zero per ingredient' END AS result;

-- S5: the offline-synced order deducted through the same hook:
-- 2 deduction movements (bun -1, chicken -150).
SELECT CASE WHEN
    (SELECT synced_from_offline FROM orders WHERE id = :'offline_order_id'::uuid) = true AND
    (SELECT count(*) FROM stock_movements WHERE order_id = :'offline_order_id'::uuid AND kind = 'deduction') = 2 AND
    (SELECT COALESCE(SUM(qty_delta),0) FROM stock_movements WHERE order_id = :'offline_order_id'::uuid AND kind = 'deduction') = -151
  THEN 'PASS S5 offline order: synced_from_offline and exactly 2 deductions summing -151'
  ELSE 'FAIL S5 offline order: synced_from_offline and exactly 2 deductions summing -151' END AS result;

-- S6: the voided UNPAID order has no movements at all.
SELECT CASE WHEN
    (SELECT count(*) FROM stock_movements WHERE order_id = :'voided_order_id'::uuid) = 0
  THEN 'PASS S6 voided unpaid order: zero stock movements'
  ELSE 'FAIL S6 voided unpaid order: zero stock movements' END AS result;

-- S7: unmapped honesty is stored on the orders themselves.
SELECT CASE WHEN
    (SELECT jsonb_array_length(inventory_unmapped) FROM orders WHERE id = :'mystery_order_id'::uuid) = 1 AND
    (SELECT inventory_unmapped -> 0 ->> 'item_id' FROM orders WHERE id = :'mystery_order_id'::uuid) = :'mystery_item_id' AND
    (SELECT jsonb_array_length(inventory_unmapped) FROM orders WHERE id = :'sale1_id'::uuid) = 0
  THEN 'PASS S7 mystery order flagged with its item id; fully-mapped sale 1 has an empty list'
  ELSE 'FAIL S7 mystery order flagged with its item id; fully-mapped sale 1 has an empty list' END AS result;

-- S8: the closed count — chicken variance -100 g / -200 paisa stored,
-- the count total is -200, and a count_variance movement carries it
-- into the ledger against this count.
SELECT CASE WHEN
    (SELECT status FROM stock_counts WHERE id = :'count_id'::uuid) = 'closed' AND
    (SELECT variance_qty FROM stock_count_lines WHERE count_id = :'count_id'::uuid AND ingredient_id = :'chicken_id'::uuid) = -100 AND
    (SELECT variance_value_paisa FROM stock_count_lines WHERE count_id = :'count_id'::uuid AND ingredient_id = :'chicken_id'::uuid) = -200 AND
    (SELECT COALESCE(SUM(variance_value_paisa),0) FROM stock_count_lines WHERE count_id = :'count_id'::uuid) = -200 AND
    (SELECT count(*) FROM stock_movements WHERE stock_count_id = :'count_id'::uuid AND kind = 'count_variance' AND ingredient_id = :'chicken_id'::uuid AND qty_delta = -100) = 1
  THEN 'PASS S8 count variance: chicken -100 / -200 stored, total -200, variance movement posted'
  ELSE 'FAIL S8 count variance: chicken -100 / -200 stored, total -200, variance movement posted' END AS result;

-- S9: movement value integrity across the whole fixture branch:
-- every row's stored value equals round(|qty| x unit cost) with the
-- quantity's sign — the write-time rounding rule, verified in bulk.
SELECT CASE WHEN
    (SELECT count(*) FROM stock_movements
      WHERE branch_id = :'branch_id'::uuid
        AND value_paisa <> (CASE WHEN qty_delta < 0 THEN -1 ELSE 1 END)
                           * round(abs(qty_delta) * unit_cost_paisa)) = 0
  THEN 'PASS S9 every fixture movement value == sign(qty) x round(|qty| x snapshot cost)'
  ELSE 'FAIL S9 every fixture movement value == sign(qty) x round(|qty| x snapshot cost)' END AS result;

-- S10: the variant override recipe exists alongside the base recipe.
SELECT CASE WHEN
    (SELECT count(*) FROM recipes WHERE menu_item_id = :'fries_id'::uuid AND variant_id IS NULL) = 1 AND
    (SELECT count(*) FROM recipes WHERE menu_item_id = :'fries_id'::uuid AND variant_id IS NOT NULL) = 1 AND
    (SELECT qty_per_unit FROM recipe_lines rl JOIN recipes r ON r.id = rl.recipe_id
      WHERE r.menu_item_id = :'fries_id'::uuid AND r.variant_id IS NOT NULL
        AND rl.ingredient_id = :'potato_id'::uuid) = 200
  THEN 'PASS S10 fries: base recipe (120 g) + Large override recipe (200 g) coexist'
  ELSE 'FAIL S10 fries: base recipe (120 g) + Large override recipe (200 g) coexist' END AS result;

-- S11: tenant B context sees none of tenant A's inventory.
SELECT set_config('app.tenant_id', :'tenant_b', false) AS ctx_b;
SELECT CASE WHEN
    (SELECT count(*) FROM ingredients WHERE id = :'bun_id'::uuid) = 0 AND
    (SELECT count(*) FROM stock_movements WHERE branch_id = :'branch_id'::uuid) = 0 AND
    (SELECT count(*) FROM recipes WHERE menu_item_id = :'fries_id'::uuid) = 0 AND
    (SELECT count(*) FROM stock_counts WHERE id = :'count_id'::uuid) = 0
  THEN 'PASS S11 tenant B context: A''s ingredients/movements/recipes/counts all invisible'
  ELSE 'FAIL S11 tenant B context: A''s ingredients/movements/recipes/counts all invisible' END AS result;

-- S12: no tenant context at all — RLS default-denies everything.
SELECT set_config('app.tenant_id', '', false) AS ctx_none;
SELECT CASE WHEN
    (SELECT count(*) FROM ingredients) = 0 AND
    (SELECT count(*) FROM stock_movements) = 0 AND
    (SELECT count(*) FROM recipes) = 0 AND
    (SELECT count(*) FROM stock_counts) = 0
  THEN 'PASS S12 no tenant context: zero rows everywhere (default deny)'
  ELSE 'FAIL S12 no tenant context: zero rows everywhere (default deny)' END AS result;
