// Mix audit guards (owner Dec 17, 2026): har counter ka session,
// hisaab aur till bilkul alag — kabhi mix nahi, kisi system ka
// hisaab kharab na ho. Exact figures, no formula change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CARRIED_FLOAT_NOTE,
  cashSessionState,
} from "./retail-day-close-easy.ts";
import {
  dedupeCounterHistoryRows,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";
import {
  drawerCounterKey,
  summarizeDrawerAttribution,
} from "./retail-drawer-attribution.ts";

const DATE = "2026-12-17";

test("carried-float row is not an open session; opened row is", () => {
  assert.equal(
    cashSessionState({
      counted_cash_paisa: null,
      opened_at: null,
      note: CARRIED_FLOAT_NOTE,
    }),
    "not_open",
  );
  assert.equal(
    cashSessionState({
      counted_cash_paisa: null,
      opened_at: "2026-12-17T04:00:00Z",
      note: null,
    }),
    "open",
  );
  // Legacy float-only row (no carried note) stays open.
  assert.equal(cashSessionState({ counted_cash_paisa: null }), "open");
  assert.equal(cashSessionState({ counted_cash_paisa: 41000 }), "closed");
});

test("same counter number in two branches never merges", () => {
  const a = summarizeDrawerAttribution(
    [
      { kind: "expense", amount_paisa: 30000, created_by: "c1", till_counter_no: 1, branch_id: "b1", business_date: DATE },
      { kind: "expense", amount_paisa: 70000, created_by: "c1b", till_counter_no: 1, branch_id: "b2", business_date: DATE },
      { kind: "customer_receipt", amount_paisa: 50000, created_by: "c1", till_counter_no: 1, branch_id: "b1", business_date: DATE },
    ],
    [],
    [],
  );
  assert.equal(a.countersByBranch.get(drawerCounterKey("b1", 1))?.expenses_paisa, 30000);
  assert.equal(a.countersByBranch.get(drawerCounterKey("b2", 1))?.expenses_paisa, 70000);
  assert.equal(a.countersByBranch.get(drawerCounterKey("b1", 1))?.net_paisa, 20000);
  assert.equal(a.countersByBranch.get(drawerCounterKey("b2", 1))?.net_paisa, -70000);
  assert.equal(a.branch.net_paisa, -50000);
});

const histRow = (
  p: Partial<CounterSessionHistoryRow>,
): CounterSessionHistoryRow => ({
  id: "s1",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  business_date: DATE,
  status: "closed",
  opened_by_name: "Counter 1",
  counted_by_name: "Counter 1",
  opened_at: null,
  closed_at: null,
  opening_float_paisa: 100000,
  bills: 2,
  net_sales_paisa: 300000,
  cash_sales_paisa: 200000,
  card_sales_paisa: 0,
  credit_sales_paisa: 0,
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
  expected_cash_paisa: 300000,
  counted_cash_paisa: 300000,
  variance_paisa: 0,
  deposit_paisa: 0,
  next_float_paisa: 100000,
  expenses_paisa: 0,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  manual_return_refunds_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
  drawer_expected_paisa: 300000,
  ...p,
});

test("duplicate session rows count once, other branch same counter stays", () => {
  const rows = dedupeCounterHistoryRows([
    histRow({ id: "latest" }),
    histRow({ id: "duplicate" }),
    histRow({ id: "b2", branch_id: "b2", branch_name: "Branch 2" }),
    histRow({ id: "yesterday", business_date: "2026-12-16" }),
  ]);
  assert.deepEqual(rows.map((r) => r.id), ["latest", "b2", "yesterday"]);
  // Exact: no double count of the duplicated day.
  assert.equal(rows.reduce((s, r) => s + r.net_sales_paisa, 0), 900000);
});

test("guards: identity re-validate, stamp migration, branch resolve, sync cashier", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const identity = read("./retail-till-identity-store.ts");
  assert.match(identity, /current >= range\.min && current <= range\.max/);
  assert.match(identity, /till_counter_no = NULL/);
  const migration = readFileSync(
    new URL("../../../infra/db/init/247_retail_till_stamp.sql", import.meta.url),
    "utf8",
  );
  for (const t of ["expenses", "supplier_transactions", "credit_transactions", "retail_sale_returns"]) {
    assert.ok(migration.includes(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS till_counter_no`), t);
  }
  assert.match(migration, /stamp_till_counter_no/);
  const sessionRoute = read("../app/api/retail/day-close/session/route.ts");
  assert.match(sessionRoute, /resolveSessionBranchId/);
  // (Owner Dec 30, 2026 — session-cycle usool supersedes the
  // Dec 17 marker) Reopen no longer undoes a close, so the
  // session route must NOT delete cash-count rows any more:
  // the closed cycle's record (and tomorrow's carried float
  // from it) stands; reopen inserts the next cycle's row.
  assert.doesNotMatch(sessionRoute, /DELETE FROM retail_cash_counts/);
  const closeRoute = read("../app/api/retail/day-close/close/route.ts");
  assert.match(closeRoute, /closedBranchId,\n          counterNo,\n          tomorrowDate/);
  const sync = read("../app/api/offline-sync/push/route.ts");
  assert.match(sync, /till_counter_no = \$2/);
  const dayClose = read("../app/api/retail/day-close/route.ts");
  assert.match(dayClose, /countersByBranch/);
  assert.match(dayClose, /viewCounters\.includes\(cn\)/);
});
