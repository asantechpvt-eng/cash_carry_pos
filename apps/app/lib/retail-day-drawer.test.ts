// (Owner Dec 30, 2026) Day-level drawer truth with per-cycle
// session rows: the current-session pick rule + the Counter
// History Expected total. The bug family: Day Close "Cash you
// should have" added the last session's opening to the whole
// day's cash sale (the day counted twice), the Z slip printed
// the FIRST session's counted, and the Counter History total
// summed every cycle's expected (the carried float counted
// once per reopen).
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { pickCurrentSessionRow } from "./retail-cash-counts-store.ts";
import {
  counterHistoryDrawerTotalPaisa,
  type CounterSessionHistoryRow,
} from "./retail-counter-history.ts";

type CountRow = {
  id: string;
  counted_cash_paisa: number | null;
  opened_at: string | null;
  created_at: string;
};
const countRow = (p: Partial<CountRow>): CountRow => ({
  id: "r1",
  counted_cash_paisa: 140000,
  opened_at: "2026-12-30T08:00:00.000Z",
  created_at: "2026-12-30T08:00:00.000Z",
  ...p,
});

test("pick: do band sessions mein aakhri khuli session jeet-ti hai", () => {
  const s1 = countRow({ id: "s1" });
  const s2 = countRow({
    id: "s2",
    counted_cash_paisa: 153200,
    opened_at: "2026-12-30T14:00:00.000Z",
    created_at: "2026-12-30T14:00:00.000Z",
  });
  assert.equal(pickCurrentSessionRow([s1, s2])?.id, "s2");
  assert.equal(pickCurrentSessionRow([s2, s1])?.id, "s2");
});

test("pick: khuli session stray counted row se jeet-ti hai (parallel rows)", () => {
  const open = countRow({
    id: "open",
    counted_cash_paisa: null,
    opened_at: "2026-12-27T08:00:00.000Z",
    created_at: "2026-12-27T08:00:00.000Z",
  });
  const stray = countRow({
    id: "stray",
    counted_cash_paisa: 0,
    opened_at: null,
    created_at: "2026-12-29T15:01:00.000Z",
  });
  assert.equal(pickCurrentSessionRow([open, stray])?.id, "open");
  assert.equal(pickCurrentSessionRow([stray, open])?.id, "open");
});

test("pick: band session ke baad stray kabhi nahi — asal session hi current", () => {
  const real = countRow({ id: "real" });
  const stray = countRow({
    id: "stray",
    counted_cash_paisa: 0,
    opened_at: null,
    created_at: "2026-12-30T15:01:00.000Z",
  });
  assert.equal(pickCurrentSessionRow([real, stray])?.id, "real");
});

test("pick: sirf carried/legacy rows hon to sab se nayi row", () => {
  const a = countRow({ id: "a", counted_cash_paisa: null, opened_at: null, created_at: "2026-12-30T07:00:00.000Z" });
  const b = countRow({ id: "b", counted_cash_paisa: null, opened_at: null, created_at: "2026-12-30T09:00:00.000Z" });
  assert.equal(pickCurrentSessionRow([a, b])?.id, "b");
  assert.equal(pickCurrentSessionRow([]), null);
});

const histRow = (
  p: Partial<CounterSessionHistoryRow>,
): CounterSessionHistoryRow => ({
  id: "h1",
  branch_id: "b1",
  branch_name: "Branch 1",
  counter_no: 1,
  business_date: "2026-12-30",
  origin: "live",
  status: "closed",
  opened_by_name: "Counter 1",
  counted_by_name: "Counter 1",
  opened_at: "2026-12-30T08:00:00.000Z",
  closed_at: "2026-12-30T13:00:00.000Z",
  opening_float_paisa: 100000,
  bills: 5,
  net_sales_paisa: 50000,
  cash_sales_paisa: 50000,
  card_sales_paisa: 0,
  credit_sales_paisa: 0,
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
  expected_cash_paisa: 140000,
  counted_cash_paisa: 140000,
  variance_paisa: 0,
  deposit_paisa: 0,
  next_float_paisa: 140000,
  expenses_paisa: 10000,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  manual_return_refunds_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
  drawer_expected_paisa: 140000,
  ...p,
});

test("total: reopen walay din Expected total sirf aakhri session ka — dugna nahi", () => {
  // Session 1: float 100000 + sale 50000 − expense 10000 = 140000.
  // Session 2: float 140000 (counted carry) + sale 13200 = 153200.
  // Purana jor: 140000 + 153200 = 293200 (galat). Drawer total: 153200.
  const s1 = histRow({});
  const s2 = histRow({
    id: "h2",
    status: "open",
    opened_at: "2026-12-30T14:00:00.000Z",
    closed_at: null,
    opening_float_paisa: 140000,
    bills: 1,
    net_sales_paisa: 13200,
    cash_sales_paisa: 13200,
    expected_cash_paisa: null,
    counted_cash_paisa: null,
    variance_paisa: null,
    next_float_paisa: null,
    expenses_paisa: 0,
    drawer_expected_paisa: 153200,
  });
  assert.equal(counterHistoryDrawerTotalPaisa([s1, s2]), 153200);
  assert.equal(counterHistoryDrawerTotalPaisa([s2, s1]), 153200);
});

test("total: alag counter / alag din / alag origin — har ek ka aakhri session jama", () => {
  const s1 = histRow({});
  const s2 = histRow({
    id: "h2",
    opened_at: "2026-12-30T14:00:00.000Z",
    closed_at: "2026-12-30T18:00:00.000Z",
    drawer_expected_paisa: 153200,
  });
  const otherCounter = histRow({ id: "h3", counter_no: 2, drawer_expected_paisa: 7000 });
  const otherDay = histRow({
    id: "h4",
    business_date: "2026-12-29",
    drawer_expected_paisa: 99000,
  });
  const offline = histRow({
    id: "h5",
    origin: "offline",
    opened_at: "2026-12-30T09:00:00.000Z",
    closed_at: "2026-12-30T10:00:00.000Z",
    drawer_expected_paisa: 42000,
  });
  assert.equal(
    counterHistoryDrawerTotalPaisa([s1, s2, otherCounter, otherDay, offline]),
    153200 + 7000 + 99000 + 42000,
  );
});

test("source pin: Day Close headline + Z slip + totals session rule par hain", () => {
  const route = readFileSync(
    new URL("../app/api/retail/day-close/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(route.includes("fetchDayDrawerBuckets"));
  assert.ok(route.includes("attribution.counters.reduce"));
  const ownerRoute = readFileSync(
    new URL("../app/api/retail/day-close/owner/route.ts", import.meta.url),
    "utf8",
  );
  assert.ok(ownerRoute.includes("fetchRangeDrawerBuckets"));
  const z = readFileSync(new URL("./retail-z-report-store.ts", import.meta.url), "utf8");
  assert.ok(z.includes("pickCurrentSessionRow(bucketRows)"));
  const dash = readFileSync(
    new URL("../app/retail/dashboard/DashboardApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(dash.includes("counterHistoryDrawerTotalPaisa(visibleSessions)"));
});
