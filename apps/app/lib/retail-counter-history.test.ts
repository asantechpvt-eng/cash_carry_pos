import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  canonicalCurrentSessionRows,
  normalizeSessionStatuses,
  sessionDrawerExpectedPaisa,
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
  jazzcash_sales_paisa: 0,
  easypaisa_sales_paisa: 0,
  bank_transfer_sales_paisa: 0,
  cash_on_delivery_sales_paisa: 0,
  expected_cash_paisa: 250000,
  counted_cash_paisa: 249000,
  variance_paisa: -1000,
  deposit_paisa: 200000,
  next_float_paisa: 49000,
  expenses_paisa: 0,
  supplier_payments_paisa: 0,
  customer_receipts_paisa: 0,
  receiving_paisa: 0,
  head_office_out_paisa: 0,
  manual_return_refunds_paisa: 0,
  safe_drops_paisa: 0,
  bank_deposits_paisa: 0,
  drawer_expected_paisa: 250000,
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
      opened_at: "2026-12-16T04:00:00Z",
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

test("complete li-di: expense payment receipt receiving Head Office exact, drawer ties My Today", () => {
  const open = row({
    status: "open",
    expected_cash_paisa: null,
    counted_cash_paisa: null,
    variance_paisa: null,
    opening_float_paisa: 500000, // Rs 5,000
    cash_sales_paisa: 2000000, // Rs 20,000 Cash+
    customer_receipts_paisa: 300000, // Rs 3,000 Cash+
    receiving_paisa: 100000, // Rs 1,000 Cash+
    expenses_paisa: 150000, // Rs 1,500 Cash-
    supplier_payments_paisa: 400000, // Rs 4,000 Cash-
    head_office_out_paisa: 200000, // Rs 2,000 Cash-
    manual_return_refunds_paisa: 50000, // Rs 500 Cash-
    safe_drops_paisa: 0,
    bank_deposits_paisa: 0,
  });
  // 5,000 + (20,000-500) + 3,000 + 1,000 - 1,500 - 4,000 - 2,000
  assert.equal(sessionDrawerExpectedPaisa(open), 2100000);
  const summary = summarizeCounterHistory([
    { ...open, drawer_expected_paisa: 2100000 },
    row({ id: "other", counter_no: 2, expenses_paisa: 99900 }),
  ]);
  const c1 = summary.find((x) => x.counter_no === 1)!;
  assert.equal(c1.expenses_paisa, 150000);
  assert.equal(c1.supplier_payments_paisa, 400000);
  assert.equal(c1.customer_receipts_paisa, 300000);
  assert.equal(c1.receiving_paisa, 100000);
  assert.equal(c1.head_office_out_paisa, 200000);
  // Closed session keeps its stored expected, never recomputed.
  assert.equal(sessionDrawerExpectedPaisa(row({})), 250000);
});

test("one screen complete record: no scroll, pagination, li-di labels, till identity", () => {
  const ui = readFileSync(new URL("../app/retail/dashboard/DashboardApp.tsx", import.meta.url), "utf8");
  const start = ui.indexOf('dashboardTab === "counter_history" && (() =>');
  const end = ui.indexOf('dashboardTab === "overview"');
  const block = ui.slice(start, end);
  assert.ok(start > 0 && end > start);
  assert.ok(!block.includes("retail-scroll"), "scroll khatam");
  for (const label of ["Cash Sale +", "Card", "Credit", "Expense -", "Supplier -", "Customer +", "Receiving +", "Head Office -", "Return -", "Expected Drawer", "Session History", "Prev", "Next", "Refund-"]) {
    assert.ok(block.includes(label), label);
  }
  assert.ok(block.includes("const PAGE = 5"));
  assert.ok(block.includes("const CARD_PAGE = 4"));
  assert.ok(block.includes("pageCounters.map"));
  const route = readFileSync(new URL("../app/api/retail/dashboard/route.ts", import.meta.url), "utf8");
  for (const marker of ["expenses_paisa", "supplier_payments_paisa", "customer_receipts_paisa", "receiving_paisa", "head_office_out_paisa", "counterHistoryMoneyBySession", "counterHistorySaleBuckets", "sessionDrawerExpectedPaisa", "dedupeCounterHistoryRows"]) {
    assert.ok(route.includes(marker), marker);
  }
  const attr = readFileSync(new URL("./retail-drawer-attribution.ts", import.meta.url), "utf8");
  assert.ok(attr.includes("entry.till_counter_no"));
});

test("Counter History card label box ke andar: EasyPaisa/Bank word bahar nahi (owner Dec 19)", () => {
  const ui = readFileSync(new URL("../app/retail/dashboard/DashboardApp.tsx", import.meta.url), "utf8");
  // Ek hi lambi bina-space wali label card se bahar nikalti thi.
  assert.ok(!ui.includes('stat("EasyPaisa/Bank/COD"'), "bina-space lambi label band");
  assert.ok(ui.includes('stat("EasyPaisa\\nBank/COD"'), "do line label, matlab wohi");
  // Stat label apne box mein wrap ho aur card grid se chaura na ho.
  assert.ok(ui.includes("whitespace-pre-line break-words"), "label wrap");
  assert.ok(ui.includes('className="min-w-0 overflow-hidden rounded-2xl border border-line bg-panel p-2 shadow-sm"'), "card overflow guard");
});

test("Session ON sirf aaj khuli session: close ke baad purani open row ON nahi (Dec 17)", () => {
  const summary = summarizeCounterHistory(
    [
      // Aaj Counter 1 session close ho gayi.
      row({ id: "today-closed", business_date: "2026-12-17", status: "closed", opened_at: "2026-12-17T04:00:00Z", counted_cash_paisa: 700000 }),
      // Purani unclosed rows (live par aisi kai hain).
      row({ id: "old-open", business_date: "2026-12-16", status: "open", opened_at: "2026-12-16T06:14:00Z", counted_cash_paisa: null }),
      row({ id: "older-open", business_date: "2026-12-15", status: "open", opened_at: "2026-12-15T03:34:00Z", counted_cash_paisa: null }),
      // Counter 2 aaj waqai khuli hai.
      row({ id: "c2-open", counter_no: 2, business_date: "2026-12-17", status: "open", opened_at: "2026-12-17T04:05:00Z", counted_cash_paisa: null }),
      // Owner carried-float row aaj, session khuli hi nahi.
      row({ id: "owner-carried", counter_no: 99, business_date: "2026-12-17", status: "open", opened_at: null, counted_cash_paisa: null }),
    ],
    [],
    "2026-12-17",
  );
  assert.equal(summary.find((s) => s.counter_no === 1)!.open_sessions, 0);
  assert.equal(summary.find((s) => s.counter_no === 2)!.open_sessions, 1);
  assert.equal(summary.find((s) => s.counter_no === 99)!.open_sessions, 0);
});

test("Session History rows: purani ON rows Closed, sirf aaj latest khuli ON (Dec 17)", () => {
  const rows = normalizeSessionStatuses(
    [
      row({ id: "today-closed", business_date: "2026-12-17", status: "closed", opened_at: "2026-12-17T04:00:00Z", counted_cash_paisa: 700000 }),
      row({ id: "old-open", business_date: "2026-12-16", status: "open", opened_at: "2026-12-16T06:14:00Z", counted_cash_paisa: null }),
      row({ id: "older-open", business_date: "2026-12-15", status: "open", opened_at: "2026-12-15T03:34:00Z", counted_cash_paisa: null }),
      row({ id: "c2-open", counter_no: 2, business_date: "2026-12-17", status: "open", opened_at: "2026-12-17T04:05:00Z", counted_cash_paisa: null }),
      row({ id: "c2-old-open", counter_no: 2, business_date: "2026-12-16", status: "open", opened_at: "2026-12-16T04:05:00Z", counted_cash_paisa: null }),
      row({ id: "owner-carried", counter_no: 99, business_date: "2026-12-17", status: "open", opened_at: null, counted_cash_paisa: null }),
    ],
    "2026-12-17",
  );
  const byId = Object.fromEntries(rows.map((r) => [r.id, r.status]));
  assert.deepEqual(byId, {
    "today-closed": "closed",
    "old-open": "closed",
    "older-open": "closed",
    "c2-open": "open",
    "c2-old-open": "closed",
    "owner-carried": "closed",
  });
  // Figures untouched.
  assert.equal(rows.find((r) => r.id === "old-open")!.net_sales_paisa, 300000);
});

// (Owner Dec 29, 2026) Current state is ONE canonical row per
// (date, counter, origin) across ALL branch buckets: the real
// open session beats a stray counted row on another branch, so
// MAIN's Sessions state for a counter is the state the counter
// itself sees.
test("canonical current session: the open row beats a stray counted row on another branch", () => {
  const rows = canonicalCurrentSessionRows([
    { id: "stray", counter_no: 1, business_date: "2026-12-27", origin: "offline", branch_id: "b2", counted_cash_paisa: 0, opened_at: null, created_at: "2026-12-28T07:00:00Z" },
    { id: "real-open", counter_no: 1, business_date: "2026-12-27", origin: "offline", branch_id: "b1", counted_cash_paisa: null, opened_at: "2026-12-27T04:05:00Z", created_at: "2026-12-27T04:05:00Z" },
    { id: "c2-closed", counter_no: 2, business_date: "2026-12-27", origin: "offline", branch_id: "b1", counted_cash_paisa: 500, opened_at: "2026-12-27T04:00:00Z", created_at: "2026-12-27T04:00:00Z" },
    { id: "c1-live", counter_no: 1, business_date: "2026-12-27", origin: "live", branch_id: "b1", counted_cash_paisa: 900, opened_at: "2026-12-27T03:00:00Z", created_at: "2026-12-27T03:00:00Z" },
  ]);
  const byKey = Object.fromEntries(rows.map((r) => [`${r.counter_no}:${r.origin}`, r.id]));
  assert.deepEqual(byKey, { "1:offline": "real-open", "2:offline": "c2-closed", "1:live": "c1-live" });
  // No open row anywhere: the latest counted row is canonical;
  // a carried-float row never beats a counted one.
  const closed = canonicalCurrentSessionRows([
    { id: "carried", counter_no: 1, business_date: "2026-12-27", origin: "offline", branch_id: "b1", counted_cash_paisa: null, opened_at: null, created_at: "2026-12-27T09:00:00Z" },
    { id: "counted", counter_no: 1, business_date: "2026-12-27", origin: "offline", branch_id: "b2", counted_cash_paisa: 0, opened_at: null, created_at: "2026-12-27T08:00:00Z" },
  ]);
  assert.deepEqual(closed.map((r) => r.id), ["counted"]);
});
