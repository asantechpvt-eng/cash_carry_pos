// Tests for lib/retail-payments-due.ts (T9 advanced, 3.6).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPaymentsDue, type DueGrnFact } from "./retail-payments-due.ts";

const TODAY = "2026-12-01";

function grn(over: Partial<DueGrnFact>): DueGrnFact {
  return {
    id: "g1",
    grn_no: "GRN-1",
    supplier_id: "s1",
    supplier_name: "Ali Traders",
    due_date: "2026-12-05",
    total_cost_paisa: 100000,
    at: "2026-11-20",
    ...over,
  };
}

test("payments due: unpaid GRN inside the window appears with full amount", () => {
  const r = buildPaymentsDue({ grns: [grn({})], credits: [], today: TODAY });
  assert.equal(r.count, 1);
  assert.equal(r.rows[0].unpaid_paisa, 100000);
  assert.equal(r.rows[0].days_until_due, 4);
  assert.equal(r.rows[0].overdue, false);
  assert.equal(r.total_unpaid_paisa, 100000);
});

test("payments due: FIFO — a payment settles the oldest GRN first", () => {
  const r = buildPaymentsDue({
    grns: [
      grn({ id: "g1", grn_no: "GRN-1", at: "2026-11-01", due_date: "2026-11-15", total_cost_paisa: 60000 }),
      grn({ id: "g2", grn_no: "GRN-2", at: "2026-11-10", due_date: "2026-12-03", total_cost_paisa: 80000 }),
    ],
    credits: [{ supplier_id: "s1", supplier_name: "Ali Traders", amount_paisa: 100000 }],
    today: TODAY,
  });
  // 100000 settles GRN-1 (60000) fully and 40000 of GRN-2.
  assert.equal(r.count, 1);
  assert.equal(r.rows[0].grn_no, "GRN-2");
  assert.equal(r.rows[0].unpaid_paisa, 40000);
});

test("payments due: fully paid and far-future GRNs never appear", () => {
  const r = buildPaymentsDue({
    grns: [
      grn({ id: "g1", total_cost_paisa: 50000 }),
      grn({ id: "g2", grn_no: "GRN-2", at: "2026-11-25", due_date: "2027-02-01", total_cost_paisa: 70000 }),
    ],
    credits: [{ supplier_id: "s1", supplier_name: "Ali Traders", amount_paisa: 50000 }],
    today: TODAY,
  });
  assert.equal(r.count, 0);
});

test("payments due: overdue included, no due_date never appears", () => {
  const r = buildPaymentsDue({
    grns: [
      grn({ id: "g1", due_date: "2026-11-20", total_cost_paisa: 30000 }),
      grn({ id: "g2", grn_no: "GRN-2", at: "2026-11-22", due_date: null, total_cost_paisa: 90000 }),
    ],
    credits: [],
    today: TODAY,
  });
  assert.equal(r.count, 1);
  assert.equal(r.rows[0].overdue, true);
  assert.equal(r.rows[0].days_until_due, -11);
  assert.equal(r.overdue_count, 1);
});

test("payments due: credits never leak across suppliers; unlinked names key by name", () => {
  const r = buildPaymentsDue({
    grns: [
      grn({ id: "g1", supplier_id: "s1", total_cost_paisa: 40000 }),
      grn({ id: "g2", grn_no: "GRN-2", supplier_id: null, supplier_name: "Free Text Co", at: "2026-11-21", total_cost_paisa: 25000 }),
    ],
    credits: [
      { supplier_id: "s2", supplier_name: "Other Supplier", amount_paisa: 999999 },
      { supplier_id: null, supplier_name: "Free Text Co", amount_paisa: 10000 },
    ],
    today: TODAY,
  });
  assert.equal(r.count, 2);
  const byNo = new Map(r.rows.map((x) => [x.grn_no, x.unpaid_paisa]));
  assert.equal(byNo.get("GRN-1"), 40000);
  assert.equal(byNo.get("GRN-2"), 15000);
});

test("payments due: sorted by due date, totals add up", () => {
  const r = buildPaymentsDue({
    grns: [
      grn({ id: "g1", due_date: "2026-12-06", total_cost_paisa: 10000 }),
      grn({ id: "g2", grn_no: "GRN-2", at: "2026-11-19", due_date: "2026-11-28", total_cost_paisa: 20000 }),
    ],
    credits: [],
    today: TODAY,
  });
  assert.equal(r.rows[0].grn_no, "GRN-2");
  assert.equal(r.rows[1].grn_no, "GRN-1");
  assert.equal(r.total_unpaid_paisa, 30000);
});
