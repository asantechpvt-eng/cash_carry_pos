-- Phase 10 SQL assertions — run as the pos_app role inside tenant
-- contexts set by run-phase10-tests.sh, so a green run also proves
-- RLS lets each side see exactly its own world (and the platform
-- store stays unreachable, checked separately by the runner).
-- psql variables: tenant_a, tenant_b, tenant_c, sheet_id,
-- journal_entry_id, lc_id, branch_id
\set ON_ERROR_STOP on
SELECT set_config('app.tenant_id', :'tenant_a', false);

-- S1: payroll journal entry: Dr 5300 == Cr 2040 == 2,755,000.
SELECT 'S' || (CASE WHEN dr = 2755000 AND cr = 2755000 THEN ' PASS' ELSE ' FAIL' END) ||
       ' payroll journal entry Dr Salary Expense 5300 == Cr Salary Payable 2040 == sheet net 2,755,000' ||
       ' dr=' || dr || ' cr=' || cr
  FROM (
    SELECT
      (SELECT COALESCE(SUM(l.debit_paisa), 0) FROM journal_lines l
         JOIN accounts a ON a.id = l.account_id
        WHERE l.entry_id = :'journal_entry_id'::uuid AND a.code = '5300') AS dr,
      (SELECT COALESCE(SUM(l.credit_paisa), 0) FROM journal_lines l
         JOIN accounts a ON a.id = l.account_id
        WHERE l.entry_id = :'journal_entry_id'::uuid AND a.code = '2040') AS cr
  ) s;

-- S2: zero unbalanced journal entries tenant-wide (structural via
--     the deferred trigger; asserted anyway).
SELECT 'S' || (CASE WHEN count(*) = 0 THEN ' PASS' ELSE ' FAIL' END) ||
       ' zero unbalanced journal entries in tenant A' || ' count=' || count(*)
  FROM (
    SELECT entry_id FROM journal_lines
     GROUP BY entry_id
    HAVING SUM(debit_paisa) <> SUM(credit_paisa)
  ) x;

-- S3: the frozen salary-sheet line, to the paisa.
SELECT 'S' || (CASE WHEN base_paisa = 3000000 AND absence_deduction_paisa = 200000
                    AND advances_paisa = 50000 AND fines_paisa = 5000
                    AND bonuses_paisa = 10000 AND net_paisa = 2755000
                    AND days_absent = 2 AND days_leave = 1 AND days_present = 1
               THEN ' PASS' ELSE ' FAIL' END) ||
       ' salary sheet line frozen exact (base 3,000,000; ded 200,000; adv 50,000; fine 5,000; bonus 10,000; net 2,755,000; absent 2; leave 1; present 1)' ||
       ' net=' || net_paisa
  FROM salary_sheet_lines
 WHERE sheet_id = :'sheet_id'::uuid;

-- S4: loyalty chain consistency for the fixture customer + final
--     balance exactly 3 (6 earn - 6 redeem + 2 earn + 1 offline).
SELECT 'S' || (CASE WHEN mismatches = 0 AND final_balance = 3 THEN ' PASS' ELSE ' FAIL' END) ||
       ' loyalty ledger chain consistent; LC final balance 3' ||
       ' mismatches=' || mismatches || ' final=' || final_balance
  FROM (
    SELECT COUNT(*) FILTER (WHERE balance_after <> running) AS mismatches,
           MAX(balance_after) FILTER (WHERE rn = total_rows) AS final_balance
      FROM (
        SELECT balance_after,
               SUM(points) OVER (ORDER BY created_at, id) AS running,
               ROW_NUMBER() OVER (ORDER BY created_at, id) AS rn,
               COUNT(*) OVER () AS total_rows
          FROM loyalty_ledger
         WHERE customer_id = :'lc_id'::uuid
      ) s
  ) t;

-- S5: no loyalty balance in tenant A ever went negative.
SELECT 'S' || (CASE WHEN count(*) = 0 THEN ' PASS' ELSE ' FAIL' END) ||
       ' no negative loyalty balance_after anywhere' || ' count=' || count(*)
  FROM loyalty_ledger WHERE balance_after < 0;

-- S6: coupon redemptions on PAID orders in the fixture branch ==
--     the Discount Report coupons section (24,800).
SELECT 'S' || (CASE WHEN COALESCE(SUM(cr.discount_paisa), 0) = 24800 THEN ' PASS' ELSE ' FAIL' END) ||
       ' coupon redemptions on paid fixture-branch orders == 24,800 (report section cross-check)' ||
       ' sum=' || COALESCE(SUM(cr.discount_paisa), 0)
  FROM coupon_redemptions cr
  JOIN orders o ON o.id = cr.order_id
 WHERE o.branch_id = :'branch_id'::uuid
   AND o.status = 'paid'
   AND cr.reversed_at IS NULL;

-- S7: tenant B context — A's payroll/loyalty/coupon world invisible.
SELECT set_config('app.tenant_id', :'tenant_b', false);
SELECT 'S' || (CASE WHEN sheets = 0 AND ledger_rows = 0 AND coupons = 0 THEN ' PASS' ELSE ' FAIL' END) ||
       ' tenant B context sees 0 salary sheets / loyalty rows / coupons of A' ||
       ' sheets=' || sheets || ' ledger=' || ledger_rows || ' coupons=' || coupons
  FROM (
    SELECT (SELECT COUNT(*) FROM salary_sheets) AS sheets,
           (SELECT COUNT(*) FROM loyalty_ledger) AS ledger_rows,
           (SELECT COUNT(*) FROM coupons) AS coupons
  ) s;

-- S8: tenant C context (platform-created) — an empty restaurant.
SELECT set_config('app.tenant_id', :'tenant_c', false);
SELECT 'S' || (CASE WHEN orders = 0 AND customers = 0 AND items = 0 AND branches = 1 THEN ' PASS' ELSE ' FAIL' END) ||
       ' tenant C (platform-created) SQL view: 0 orders/customers/items, exactly its 1 Main Branch' ||
       ' orders=' || orders || ' customers=' || customers || ' items=' || items || ' branches=' || branches
  FROM (
    SELECT (SELECT COUNT(*) FROM orders) AS orders,
           (SELECT COUNT(*) FROM customers) AS customers,
           (SELECT COUNT(*) FROM menu_items) AS items,
           (SELECT COUNT(*) FROM branches) AS branches
  ) s;
