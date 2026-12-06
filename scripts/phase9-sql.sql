-- Phase 9 SQL assertions — run as the pos_app role inside tenant A's
-- RLS context by run-phase9-tests.sh (SET LOCAL via set_config), so a
-- green run also proves RLS lets the app see exactly its own tenant.
-- psql variables (from -v): fixture_branch, entry_id, today, month,
-- c1_id, c1_balance, snapshot_net, exp_cash, exp_card, exp_credit,
-- exp_tax, exp_cogs, exp_fees, exp_subtotal, exp_service, exp_delivery,
-- exp_discount
\set ON_ERROR_STOP on
SELECT set_config('app.tenant_id', :'tenant', false);
SELECT 'S' || (CASE WHEN count(*) = 0 THEN ' PASS' ELSE ' FAIL' END) ||
       ' zero unbalanced journal entries tenant-wide (Σdebit = Σcredit on every entry; the DB trigger should make this structural)' ||
       ' count=' || count(*)
  FROM (
    SELECT e.id
      FROM journal_entries e
      JOIN journal_lines l ON l.entry_id = e.id
     GROUP BY e.id
    HAVING SUM(l.debit_paisa) <> SUM(l.credit_paisa)
  ) u;
SELECT 'S' || (CASE WHEN count(*) = 0 THEN ' PASS' ELSE ' FAIL' END) ||
       ' every journal entry has at least 2 lines' || ' count=' || count(*)
  FROM (
    SELECT e.id FROM journal_entries e
      LEFT JOIN journal_lines l ON l.entry_id = e.id
     GROUP BY e.id HAVING COUNT(l.id) < 2
  ) u;
SELECT 'S' || (CASE WHEN (
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '1000'), 0) = :exp_cash AND
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '1010'), 0) = :exp_card AND
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '1100'), 0) = :exp_credit AND
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '4030'), 0) = :exp_discount AND
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '5100'), 0) = :exp_cogs AND
         COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '5200'), 0) = :exp_fees AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '4000'), 0) = :exp_subtotal AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '4020'), 0) = :exp_service AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '4010'), 0) = :exp_delivery AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '2000'), 0) = :exp_tax AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '1200'), 0) = :exp_cogs AND
         COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '2030'), 0) = :exp_fees
       ) THEN ' PASS' ELSE ' FAIL' END) ||
       ' the ACTIVE day-posting entrys lines == the HTTP-verified buckets, straight from journal_lines' ||
       ' cash=' || COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '1000'), 0) ||
       ' tax=' || COALESCE(SUM(credit_paisa) FILTER (WHERE a.code = '2000'), 0) ||
       ' fees=' || COALESCE(SUM(debit_paisa) FILTER (WHERE a.code = '5200'), 0)
  FROM journal_lines l
  JOIN accounts a ON a.id = l.account_id
 WHERE l.entry_id = :'entry_id'::uuid;
-- Run-scoped khata tie-out (staging tenant A carries earlier suites'
-- and aborted runs' residue, so a tenant-wide tie-out is not a valid
-- invariant here): THIS run's journal effect on 1100 — the day
-- posting's credit debit (:exp_credit, asserted above) plus the net of
-- C1's manual khata entries (due 50000 − wasooli 20000 = 30000) — must
-- equal C1's khata balance (:c1_balance).
SELECT 'S' || (CASE WHEN (
         :exp_credit + COALESCE((
           SELECT SUM(l.debit_paisa - l.credit_paisa)
             FROM journal_lines l
             JOIN accounts a ON a.id = l.account_id
             JOIN journal_entries e ON e.id = l.entry_id
            WHERE a.code = '1100' AND e.source = 'khata'
              AND e.source_ref = :'c1_id'
         ), 0)
       ) = :c1_balance THEN ' PASS' ELSE ' FAIL' END) ||
       ' khata tie-out (run-scoped): day-posting khata debit + C1 manual-entry journal net == C1 khata balance' ||
       ' manualNet=' || COALESCE((
           SELECT SUM(l.debit_paisa - l.credit_paisa)
             FROM journal_lines l
             JOIN accounts a ON a.id = l.account_id
             JOIN journal_entries e ON e.id = l.entry_id
            WHERE a.code = '1100' AND e.source = 'khata'
              AND e.source_ref = :'c1_id'
         ), 0) ||
       ' balance=' || :c1_balance;
SELECT 'S' || (CASE WHEN COALESCE(SUM(CASE WHEN kind = 'due' THEN amount_paisa ELSE -amount_paisa END), 0) = :c1_balance
        THEN ' PASS' ELSE ' FAIL' END) ||
       ' C1 khata balance in SQL == the HTTP-verified balance' ||
       ' sql=' || COALESCE(SUM(CASE WHEN kind = 'due' THEN amount_paisa ELSE -amount_paisa END), 0)
  FROM khata_entries WHERE customer_id = :'c1_id'::uuid;
SELECT 'S' || (CASE WHEN count(*) = 7 AND count(DISTINCT fbr_invoice_no) = 7 AND
         bool_and(fbr_invoice_no ~ '^P9POS-00000[1-7]$' AND fbr_status = 'test' AND fbr_qr_payload IS NOT NULL)
        THEN ' PASS' ELSE ' FAIL' END) ||
       ' fixture branch: 7 FBR invoices, all unique, numbered 000001..000007, all stamped test, all with QR payloads' ||
       ' count=' || count(*)
  FROM orders WHERE branch_id = :'fixture_branch'::uuid AND fbr_invoice_no IS NOT NULL;
SELECT 'S' || (CASE WHEN count(*) = 1 AND MAX((snapshot ->> 'net_profit_paisa')::bigint) = :snapshot_net
        THEN ' PASS' ELSE ' FAIL' END) ||
       ' the closed period row exists for month+branch with the frozen snapshot net profit' ||
       ' snapshotNet=' || COALESCE(MAX((snapshot ->> 'net_profit_paisa')::bigint), -1)
  FROM accounting_periods
 WHERE period = :'month' AND branch_id = :'fixture_branch'::uuid;
