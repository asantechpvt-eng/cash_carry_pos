// Unit tests for the Retail Purchases page shaping
// (lib/retail-purchases.ts, Xona full-parity Nov 2026).
// Run: node --test lib/retail-purchases.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  groupPurchasesByMonth,
  summarizePurchaseRows,
} from "./retail-purchases.ts";
import type { PurchaseReportGrn } from "./retail-purchases-store.ts";

function grn(over: Partial<PurchaseReportGrn>): PurchaseReportGrn {
  return {
    grn_no: "GRN-1",
    created_at: "2026-11-05T10:00:00Z",
    supplier_name: "Supplier A",
    status: "posted",
    item_count: 2,
    total_cost_paisa: 100000,
    received_at: "2026-11-05T10:00:00Z",
    ...over,
  };
}

test("groupPurchasesByMonth always returns twelve months, zero-filled", () => {
  const months = groupPurchasesByMonth([], 2026);
  assert.equal(months.length, 12);
  assert.deepEqual(
    months.map((m) => m.label),
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  );
  assert.ok(months.every((m) => m.notes === 0 && m.posted_cost_paisa === 0));
});

test("groupPurchasesByMonth counts posted cost only in the headline", () => {
  const months = groupPurchasesByMonth(
    [
      grn({ created_at: "2026-11-05T10:00:00Z", total_cost_paisa: 100000 }),
      grn({ grn_no: "GRN-2", created_at: "2026-11-20T10:00:00Z", status: "draft", total_cost_paisa: 40000, received_at: null }),
      grn({ grn_no: "GRN-3", created_at: "2026-01-10T10:00:00Z", total_cost_paisa: 70000 }),
      grn({ grn_no: "GRN-4", created_at: "2025-11-10T10:00:00Z", total_cost_paisa: 99999 }),
    ],
    2026,
  );
  const nov = months[10];
  assert.equal(nov.notes, 2);
  assert.equal(nov.posted_notes, 1);
  assert.equal(nov.posted_cost_paisa, 100000);
  assert.equal(nov.all_cost_paisa, 140000);
  assert.equal(months[0].posted_cost_paisa, 70000);
  // A 2025 row never lands in the 2026 chart.
  assert.equal(months.reduce((s, m) => s + m.all_cost_paisa, 0), 210000);
});

test("summarizePurchaseRows splits drafts from posted cost", () => {
  const totals = summarizePurchaseRows([
    grn({ total_cost_paisa: 100000 }),
    grn({ grn_no: "GRN-2", status: "draft", total_cost_paisa: 40000, received_at: null }),
    grn({ grn_no: "GRN-3", total_cost_paisa: 60000 }),
  ]);
  assert.equal(totals.notes, 3);
  assert.equal(totals.posted_notes, 2);
  assert.equal(totals.draft_notes, 1);
  assert.equal(totals.posted_cost_paisa, 160000);
  assert.equal(totals.all_cost_paisa, 200000);
});

test("purchases net of sent purchase returns (228)", () => {
  const returns = [
    {
      id: "r1",
      return_no: "RTV-1",
      sent_at: "2026-11-06T10:00:00Z",
      supplier_name: "Supplier A",
      total_claim_paisa: 114000,
      grn_no: "GRN-1",
    },
  ];
  const totals = summarizePurchaseRows(
    [grn({ total_cost_paisa: 285000 })],
    returns,
  );
  assert.equal(totals.posted_cost_paisa, 285000);
  assert.equal(totals.returns_claim_paisa, 114000);
  assert.equal(totals.net_posted_cost_paisa, 171000);
  const months = groupPurchasesByMonth(
    [grn({ created_at: "2026-11-05T10:00:00Z", total_cost_paisa: 285000 })],
    2026,
    returns,
  );
  assert.equal(months[10].returns_claim_paisa, 114000);
  assert.equal(months[10].net_posted_cost_paisa, 171000);
});
