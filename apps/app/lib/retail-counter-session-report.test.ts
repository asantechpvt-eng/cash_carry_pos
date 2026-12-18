import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import type { CounterSessionHistoryRow } from "./retail-counter-history.ts";
import {
  buildCounterSessionReportCsv,
  counterFilterKey,
  counterReportLabel,
  counterSessionReportTotals,
  filterCounterSessions,
} from "./retail-counter-session-report.ts";

const row = (
  p: Partial<CounterSessionHistoryRow>,
): CounterSessionHistoryRow => ({
  id: "s1",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  business_date: "2026-12-19",
  status: "closed",
  opened_by_name: "Counter 1",
  opened_by_username: "counter1@alkareemcashandcarry.local",
  counted_by_name: "Counter 1",
  opened_at: null,
  closed_at: null,
  opening_float_paisa: 50000,
  bills: 2,
  net_sales_paisa: 300000,
  cash_sales_paisa: 200000,
  card_sales_paisa: 100000,
  credit_sales_paisa: 0,
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
  expected_cash_paisa: 240000,
  counted_cash_paisa: 239000,
  variance_paisa: -1000,
  deposit_paisa: 190000,
  next_float_paisa: 49000,
  expenses_paisa: 10000,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  manual_return_refunds_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
  drawer_expected_paisa: 240000,
  ...p,
});

// Counter 1: float 500 + cash 2000 - expense 100 = drawer 2400.
const c1 = row({});
// Counter 2: float 500 + cash 1000 + receipt 300 - supplier 200
// = drawer 1600. Alag counter, alag hisaab.
const c2 = row({
  id: "s2",
  counter_no: 2,
  opened_by_name: "Counter 2",
  opened_by_username: "counter2@alkareemcashandcarry.local",
  bills: 1,
  net_sales_paisa: 100000,
  cash_sales_paisa: 100000,
  card_sales_paisa: 0,
  expenses_paisa: 0,
  supplier_payments_paisa: 20000,
  customer_receipts_paisa: 30000,
  expected_cash_paisa: 160000,
  counted_cash_paisa: 160000,
  variance_paisa: 0,
  drawer_expected_paisa: 160000,
});
// Doosri branch ka Counter 1 — naam wahi, hisaab alag.
const b2c1 = row({
  id: "s3",
  branch_id: "b2",
  branch_name: "Branch 2",
  bills: 1,
  net_sales_paisa: 50000,
  cash_sales_paisa: 50000,
  card_sales_paisa: 0,
  expenses_paisa: 0,
  variance_paisa: 0,
  drawer_expected_paisa: 100000,
});

test("har counter ka hisaab alag — filter sirf usi counter ki sessions", () => {
  const rows = [c1, c2, b2c1];
  assert.deepEqual(
    filterCounterSessions(rows, counterFilterKey("b1", 1)).map((r) => r.id),
    ["s1"],
  );
  assert.deepEqual(
    filterCounterSessions(rows, counterFilterKey("b1", 2)).map((r) => r.id),
    ["s2"],
  );
  assert.deepEqual(
    filterCounterSessions(rows, counterFilterKey("b2", 1)).map((r) => r.id),
    ["s3"],
  );
  assert.equal(filterCounterSessions(rows, "all").length, 3);
});

test("totals exact — visible sessions ka sum, Cash- direction sahi", () => {
  const t = counterSessionReportTotals([c1, c2]);
  assert.equal(t.sessions, 2);
  assert.equal(t.bills, 3);
  assert.equal(t.net_sales_paisa, 400000);
  assert.equal(t.cash_sales_paisa, 300000);
  assert.equal(t.card_sales_paisa, 100000);
  assert.equal(t.expenses_paisa, 10000);
  assert.equal(t.supplier_payments_paisa, 20000);
  assert.equal(t.customer_receipts_paisa, 30000);
  assert.equal(t.drawer_expected_paisa, 400000);
  assert.equal(t.variance_paisa, -1000);
  // Sirf Counter 2 chuna to total sirf Counter 2 ka.
  const only = counterSessionReportTotals(
    filterCounterSessions([c1, c2, b2c1], counterFilterKey("b1", 2)),
  );
  assert.equal(only.net_sales_paisa, 100000);
  assert.equal(only.drawer_expected_paisa, 160000);
});

test("CSV screen wali rows + Total, Cash- negative, username ID likha", () => {
  const csv = buildCounterSessionReportCsv([c1, c2], (r) =>
    counterReportLabel(r.counter_no, r.opened_by_name, r.opened_by_username),
  );
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 4); // header + 2 sessions + total
  assert.match(lines[1], /Counter 1 — Counter 1 \(counter1\)|Counter 1 — counter1/);
  assert.match(lines[1], /-100\.00/); // expense Cash-
  assert.match(lines[2], /-200\.00/); // supplier payment Cash-
  assert.match(lines[2], /300\.00/); // customer receipt Cash+
  assert.match(lines[3], /^Total/);
  assert.match(lines[3], /4000\.00/); // net sales total Rs 4,000
});

test("counter label — till naam + username ID, Owner 3 jaisa naam nahi", () => {
  assert.equal(
    counterReportLabel(1, "Counter 1", "counter1@alkareemcashandcarry.local"),
    "Counter 1 — counter1",
  );
  assert.equal(counterReportLabel(99, "Waqas", "waqas"), "Owner — Waqas (waqas)");
  assert.equal(counterReportLabel(2, null, null), "Counter 2");
});

test("report hub + section pin — Counter Session Report maujood, tick catalog se", () => {
  const hub = readFileSync(new URL("./retail-reports-hub.ts", import.meta.url), "utf8");
  assert.match(hub, /id: "counter-sessions"/);
  assert.match(hub, /Counter Session Report/);
  const app = readFileSync(
    new URL("../app/retail/reports/ReportsApp.tsx", import.meta.url),
    "utf8",
  );
  assert.match(app, /"counter-sessions": \(\) => <CounterSessionReportSection \/>/);
});
