// @ts-nocheck
// Rider work view tests (051): the rider is a full staff member —
// who may see a rider's deliveries/earnings, and how a month of
// days adds up (settled days are immutable history; COD in hand
// counts UNSETTLED days only).
import { test } from "node:test";
import assert from "node:assert/strict";

import { canViewRiderWork, summarizeRiderDays } from "./rider-work.ts";

const ME = "11111111-1111-4111-8111-111111111111";
const OTHER_RIDER = "22222222-2222-4222-8222-222222222222";

test("rider work: the rider sees his OWN work (and only his own)", () => {
  assert.equal(canViewRiderWork("rider", ME, ME), true);
  assert.equal(canViewRiderWork("rider", ME, OTHER_RIDER), false); // zero of another rider's data
});

test("rider work: owner + manager see the rider's work block; other roles do not", () => {
  assert.equal(canViewRiderWork("owner", ME, OTHER_RIDER), true);
  assert.equal(canViewRiderWork("supervisor", ME, OTHER_RIDER), true);
  for (const r of ["cashier", "waiter", "kitchen"]) {
    assert.equal(canViewRiderWork(r, ME, OTHER_RIDER), false, r);
  }
});

test("rider work summary: totals add up; in-hand counts unsettled days only", () => {
  const s = summarizeRiderDays([
    { trading_day: "2026-10-01", branch_name: "Main", delivered_count: 5, cod_cash_paisa: 500_00, fees_earned_paisa: 50_00, net_payable_paisa: 450_00, settled: true },
    { trading_day: "2026-10-02", branch_name: "Main", delivered_count: 3, cod_cash_paisa: 300_00, fees_earned_paisa: 30_00, net_payable_paisa: 270_00, settled: false },
    { trading_day: "2026-10-03", branch_name: "Main", delivered_count: 2, cod_cash_paisa: 120_00, fees_earned_paisa: 20_00, net_payable_paisa: 100_00, settled: false },
  ]);
  assert.equal(s.deliveries, 10);
  assert.equal(s.fees_earned_paisa, 100_00);
  assert.equal(s.cod_collected_paisa, 920_00);
  assert.equal(s.cod_in_hand_paisa, 420_00); // the settled day's cash is already handed over
  assert.equal(s.net_to_settle_paisa, 370_00);
  assert.equal(s.settled_days, 1);
  assert.equal(s.pending_days, 2);
});

test("rider work summary: an empty month is all zeros", () => {
  const s = summarizeRiderDays([]);
  assert.equal(s.deliveries, 0);
  assert.equal(s.cod_in_hand_paisa, 0);
});
