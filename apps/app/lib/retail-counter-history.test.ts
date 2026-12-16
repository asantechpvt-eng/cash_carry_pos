import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeCounterHistory,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";

const row = (
  p: Partial<CounterSessionHistoryRow>,
): CounterSessionHistoryRow => ({
  id: "s1",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  business_date: "2026-12-16",
  status: "closed",
  opened_by_name: "Counter 1",
  counted_by_name: "Counter 1",
  opened_at: null,
  closed_at: null,
  opening_float_paisa: 50000,
  bills: 2,
  net_sales_paisa: 300000,
  cash_sales_paisa: 200000,
  card_sales_paisa: 100000,
  credit_sales_paisa: 0,
  expected_cash_paisa: 250000,
  counted_cash_paisa: 249000,
  variance_paisa: -1000,
  deposit_paisa: 200000,
  next_float_paisa: 49000,
  ...p,
});

test("har counter alag — Counter 1, Counter 2 aur doosri branch ka Counter 1 mix nahi", () => {
  const summary = summarizeCounterHistory([
    row({}),
    row({
      id: "s2",
      business_date: "2026-12-15",
      bills: 1,
      net_sales_paisa: 100000,
      cash_sales_paisa: 100000,
      variance_paisa: 0,
    }),
    row({
      id: "s3",
      counter_no: 2,
      opened_by_name: "Counter 2",
      bills: 3,
      net_sales_paisa: 700000,
      cash_sales_paisa: 700000,
      variance_paisa: 500,
      status: "open",
    }),
    row({
      id: "s4",
      branch_id: "b2",
      branch_name: "Branch 2",
      bills: 4,
      net_sales_paisa: 900000,
      cash_sales_paisa: 900000,
      variance_paisa: 0,
    }),
  ]);
  assert.equal(summary.length, 3);
  const c1 = summary.find(
    (s) => s.branch_id === "b1" && s.counter_no === 1,
  )!;
  assert.equal(c1.sessions, 2);
  assert.equal(c1.bills, 3);
  assert.equal(c1.net_sales_paisa, 400000);
  assert.equal(c1.cash_sales_paisa, 300000);
  assert.equal(c1.variance_paisa, -1000);
  assert.equal(c1.last_business_date, "2026-12-16");
  const c2 = summary.find((s) => s.counter_no === 2)!;
  assert.equal(c2.net_sales_paisa, 700000);
  assert.equal(c2.open_sessions, 1);
  const b2c1 = summary.find((s) => s.branch_id === "b2")!;
  assert.equal(b2c1.net_sales_paisa, 900000);
});
