// Unit tests for the table status model (lib/table-status.ts):
// which orders keep a table busy, the per-table state precedence
// (Bill requested > Occupied > Held > Free), combined totals and
// counts when several orders share one table, the exclusion of
// settled/dead/pending-self orders, and the elapsed-time and
// one-line label wording every surface renders.
// Run: node --test lib/table-status.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  deriveTableOccupancy,
  formatElapsed,
  isTableOccupyingOrder,
  summarizeTableOrders,
  tableOccupancyDetail,
  tableOccupancyFor,
  tableOccupancyLabel,
  type TableOrderLite,
} from "./table-status.ts";
import type { OrderRow } from "./client.ts";

function row(partial: Partial<OrderRow>): OrderRow {
  return {
    id: "o1",
    branch_id: "b1",
    till_session_id: "s1",
    order_number: 1,
    trading_day: "2026-10-20",
    type: "dine_in",
    table_id: "t1",
    status: "open",
    subtotal_paisa: 0,
    discount_total_paisa: 0,
    service_total_paisa: 0,
    tax_total_paisa: 0,
    grand_total_paisa: 100_000,
    discount_rule_id: null,
    discount_reason_id: null,
    discount_name: null,
    discount_approved_by: null,
    created_by: "u1",
    paid_at: null,
    created_at: "2026-10-20T10:00:00.000Z",
    ...partial,
  } as OrderRow;
}

const T1 = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const T0 = Date.parse("2026-10-20T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

// ---- the occupying predicate ---------------------------------------------

test("isTableOccupyingOrder: open and held dine-in table orders count", () => {
  assert.equal(isTableOccupyingOrder(row({ status: "open" })), true);
  assert.equal(isTableOccupyingOrder(row({ status: "held" })), true);
});

test("isTableOccupyingOrder: settled and dead orders never occupy", () => {
  for (const status of ["paid", "voided", "refunded", "rejected"]) {
    assert.equal(isTableOccupyingOrder(row({ status })), false, status);
  }
});

test("isTableOccupyingOrder: no table or not dine-in never occupies", () => {
  assert.equal(isTableOccupyingOrder(row({ table_id: null })), false);
  assert.equal(isTableOccupyingOrder(row({ table_id: "" })), false);
  assert.equal(isTableOccupyingOrder(row({ type: "takeaway" })), false);
  assert.equal(isTableOccupyingOrder(row({ type: "delivery" })), false);
});

test("isTableOccupyingOrder: a pending staff self order does not occupy; a confirmed one is an ordinary order", () => {
  assert.equal(
    isTableOccupyingOrder(row({ status: "open", self_status: "pending" })),
    false,
  );
  assert.equal(
    isTableOccupyingOrder(row({ status: "open", self_status: "confirmed" })),
    true,
  );
  assert.equal(isTableOccupyingOrder(row({ status: "open", self_status: null })), true);
});

// ---- per-table derivation --------------------------------------------------

test("deriveTableOccupancy: no orders — every table reads Free", () => {
  const map = deriveTableOccupancy([]);
  assert.equal(map.size, 0);
  const occ = tableOccupancyFor(map, T1);
  assert.equal(occ.kind, "free");
  assert.equal(occ.orderCount, 0);
  assert.equal(occ.totalPaisa, 0);
  assert.equal(occ.oldestCreatedAt, null);
});

test("deriveTableOccupancy: one open order — Occupied with its total and start", () => {
  const map = deriveTableOccupancy([
    row({ table_id: T1, grand_total_paisa: 543_200, created_at: iso(T0) }),
  ]);
  const occ = tableOccupancyFor(map, T1);
  assert.equal(occ.kind, "occupied");
  assert.equal(occ.orderCount, 1);
  assert.equal(occ.totalPaisa, 543_200);
  assert.equal(occ.oldestCreatedAt, iso(T0));
  assert.deepEqual(occ.orderNumbers, [1]);
  // A different table stays free.
  assert.equal(tableOccupancyFor(map, T2).kind, "free");
});

test("deriveTableOccupancy: several orders on one table combine — count, total, OLDEST start", () => {
  const map = deriveTableOccupancy([
    row({ id: "a", order_number: 7, table_id: T1, grand_total_paisa: 500_000, created_at: iso(T0 + 15 * 60_000) }),
    row({ id: "b", order_number: 5, table_id: T1, grand_total_paisa: 410_000, created_at: iso(T0) }),
    // Noise that must not leak in: a paid order on the same table,
    // an open order on another table.
    row({ id: "c", order_number: 6, table_id: T1, status: "paid", grand_total_paisa: 999_900, created_at: iso(T0 - 60_000) }),
    row({ id: "d", order_number: 8, table_id: T2, grand_total_paisa: 100_000, created_at: iso(T0) }),
  ]);
  const occ = tableOccupancyFor(map, T1);
  assert.equal(occ.kind, "occupied");
  assert.equal(occ.orderCount, 2);
  assert.equal(occ.totalPaisa, 910_000);
  assert.equal(occ.oldestCreatedAt, iso(T0));
  assert.deepEqual(occ.orderNumbers, [5, 7]);
});

test("deriveTableOccupancy: held-only table is Held; open + held is Occupied", () => {
  const heldOnly = deriveTableOccupancy([
    row({ table_id: T1, status: "held" }),
    row({ id: "b", table_id: T1, status: "held" }),
  ]);
  assert.equal(tableOccupancyFor(heldOnly, T1).kind, "held");
  assert.equal(tableOccupancyFor(heldOnly, T1).orderCount, 2);

  const mixed = deriveTableOccupancy([
    row({ table_id: T1, status: "held" }),
    row({ id: "b", table_id: T1, status: "open" }),
  ]);
  assert.equal(tableOccupancyFor(mixed, T1).kind, "occupied");
});

test("deriveTableOccupancy: an open order that asked for the bill makes the table Bill requested", () => {
  const map = deriveTableOccupancy([
    row({ table_id: T1, status: "open", bill_requested: true }),
    row({ id: "b", table_id: T1, status: "held" }),
  ]);
  assert.equal(tableOccupancyFor(map, T1).kind, "bill_requested");
});

test("deriveTableOccupancy: a bill flag on a HELD order does not raise the state", () => {
  const map = deriveTableOccupancy([
    row({ table_id: T1, status: "held", bill_requested: true }),
  ]);
  assert.equal(tableOccupancyFor(map, T1).kind, "held");
});

// ---- the waiter-set summary (server-scoped orders) -------------------------
// Owner rule, Oct 24 2026: paid means free — a paid order never
// occupies its table, even in kitchen paper mode (this supersedes
// the old paid-but-unserved carve-out).

test("summarizeTableOrders: a table with only paid orders reads Free", () => {
  const lite: (TableOrderLite & { order_number: number })[] = [
    { status: "paid", grand_total_paisa: 250_000, created_at: iso(T0), order_number: 9 },
  ];
  const occ = summarizeTableOrders(lite);
  assert.equal(occ.kind, "free");
  assert.equal(occ.orderCount, 0);
  assert.equal(occ.totalPaisa, 0);
  assert.equal(occ.oldestCreatedAt, null);
});

test("summarizeTableOrders: a stale bill flag on a paid order does not cry Bill requested — the table is Free", () => {
  const occ = summarizeTableOrders([
    { status: "paid", grand_total_paisa: 1, created_at: iso(T0), bill_requested: true },
  ]);
  assert.equal(occ.kind, "free");
  assert.equal(occ.orderCount, 0);
});

test("summarizeTableOrders: a paid order beside an open one is ignored — only the open order counts", () => {
  const occ = summarizeTableOrders([
    { status: "paid", grand_total_paisa: 999_900, created_at: iso(T0 - 60_000), order_number: 6 },
    { status: "open", grand_total_paisa: 100_000, created_at: iso(T0), order_number: 7 },
  ]);
  assert.equal(occ.kind, "occupied");
  assert.equal(occ.orderCount, 1);
  assert.equal(occ.totalPaisa, 100_000);
  assert.deepEqual(occ.orderNumbers, [7]);
});

test("summarizeTableOrders: dead statuses in the set are ignored entirely", () => {
  const occ = summarizeTableOrders([
    { status: "voided", grand_total_paisa: 500, created_at: iso(T0) },
    { status: "refunded", grand_total_paisa: 500, created_at: iso(T0) },
  ]);
  assert.equal(occ.kind, "free");
  assert.equal(occ.orderCount, 0);
});

// ---- elapsed + labels --------------------------------------------------------

test("formatElapsed: minutes, hours, and the just-now floor", () => {
  assert.equal(formatElapsed(iso(T0), T0), "Just now");
  assert.equal(formatElapsed(iso(T0), T0 + 59_000), "Just now");
  assert.equal(formatElapsed(iso(T0), T0 + 60_000), "1 min");
  assert.equal(formatElapsed(iso(T0), T0 + 25 * 60_000), "25 min");
  assert.equal(formatElapsed(iso(T0), T0 + 59 * 60_000), "59 min");
  assert.equal(formatElapsed(iso(T0), T0 + 60 * 60_000), "1 h");
  assert.equal(formatElapsed(iso(T0), T0 + 125 * 60_000), "2 h 5 min");
  // Clock skew (order stamp ahead of the clock) never goes negative.
  assert.equal(formatElapsed(iso(T0 + 5 * 60_000), T0), "Just now");
  assert.equal(formatElapsed("not-a-date", T0), "Just now");
});

test("labels: the words always carry state + total + elapsed, never colour alone", () => {
  const now = T0 + 25 * 60_000;
  const single = tableOccupancyFor(
    deriveTableOccupancy([row({ table_id: T1, grand_total_paisa: 543_200, created_at: iso(T0) })]),
    T1,
  );
  assert.equal(tableOccupancyLabel(single, now), "Occupied · Rs 5,432 · 25 min");
  assert.equal(tableOccupancyDetail(single, now), "Rs 5,432 · 25 min");

  const multi = tableOccupancyFor(
    deriveTableOccupancy([
      row({ id: "a", table_id: T1, grand_total_paisa: 500_000, created_at: iso(T0 + 15 * 60_000) }),
      row({ id: "b", table_id: T1, grand_total_paisa: 410_000, created_at: iso(T0) }),
    ]),
    T1,
  );
  assert.equal(
    tableOccupancyLabel(multi, T0 + 40 * 60_000),
    "Occupied · 2 orders · Rs 9,100 · 40 min",
  );

  const billed = tableOccupancyFor(
    deriveTableOccupancy([row({ table_id: T1, status: "open", bill_requested: true, created_at: iso(T0) })]),
    T1,
  );
  assert.equal(tableOccupancyLabel(billed, now), "Bill requested · Rs 1,000 · 25 min");

  const free = tableOccupancyFor(deriveTableOccupancy([]), T1);
  assert.equal(tableOccupancyLabel(free, now), "Free");
  assert.equal(tableOccupancyDetail(free, now), null);
});
