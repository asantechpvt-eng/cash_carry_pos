// Unit tests for the Return Items Report core
// (lib/retail-return-items.ts): row shaping (Walking Customer
// default, type labels), totals, and per-type buckets across all
// four return sources.
// Run: node --test lib/retail-return-items.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeReturnItems,
  type ReturnItemLineInput,
} from "./retail-return-items.ts";

const LINES: ReturnItemLineInput[] = [
  {
    return_date: "2026-12-03",
    return_no: "RET-0007",
    product_name: "Basmati Rice 5kg",
    unit_name: "Bag",
    qty: 1,
    rate_paisa: 185000,
    amount_paisa: 185000,
    customer_name: "Bilal Kiryana Store",
    return_type: "bill",
    reason: "Damaged bag",
  },
  {
    return_date: "2026-12-03",
    return_no: "RET-0008",
    product_name: "Chawal Khula Basmati",
    unit_name: "kg",
    qty: 2.5,
    rate_paisa: 38000,
    amount_paisa: 95000,
    customer_name: null,
    return_type: "manual",
    reason: "Wrong item",
  },
  {
    return_date: "2026-12-03",
    return_no: "RET-0009",
    product_name: "Sugar 1kg",
    unit_name: null,
    qty: 3,
    rate_paisa: 15000,
    amount_paisa: 45000,
    customer_name: "ALI",
    return_type: "mixed",
    reason: "Exchange",
  },
  {
    return_date: "2026-12-03",
    return_no: null,
    product_name: "Tea 250g",
    unit_name: "Pack",
    qty: 1,
    rate_paisa: 42000,
    amount_paisa: 42000,
    customer_name: null,
    return_type: "bill-line",
    reason: null,
  },
];

test("rows: Walking Customer default, type labels, missing reason", () => {
  const report = summarizeReturnItems(LINES);
  assert.equal(report.rows.length, 4);
  assert.equal(report.rows[0].customer_name, "Bilal Kiryana Store");
  assert.equal(report.rows[0].return_type_label, "Bill return");
  assert.equal(report.rows[1].customer_name, "Walking Customer");
  assert.equal(report.rows[1].return_type_label, "Manual return (no bill)");
  assert.equal(report.rows[2].return_type_label, "Return on new bill (exchange)");
  assert.equal(report.rows[3].return_no, "—");
  assert.equal(report.rows[3].reason, "—");
  assert.equal(report.rows[3].return_type_label, "Return line on bill");
});

test("totals: lines, distinct returns, qty, amount", () => {
  const report = summarizeReturnItems(LINES);
  assert.equal(report.totals.lines, 4);
  assert.equal(report.totals.returns, 3);
  assert.equal(report.totals.qty, 7.5);
  assert.equal(report.totals.amount_paisa, 185000 + 95000 + 45000 + 42000);
});

test("by_type buckets every source", () => {
  const report = summarizeReturnItems(LINES);
  assert.deepEqual(report.by_type.bill, { lines: 1, qty: 1, amount_paisa: 185000 });
  assert.deepEqual(report.by_type.manual, { lines: 1, qty: 2.5, amount_paisa: 95000 });
  assert.deepEqual(report.by_type.mixed, { lines: 1, qty: 3, amount_paisa: 45000 });
  assert.deepEqual(report.by_type["bill-line"], { lines: 1, qty: 1, amount_paisa: 42000 });
});

test("empty range: zero totals, no rows", () => {
  const report = summarizeReturnItems([]);
  assert.equal(report.rows.length, 0);
  assert.equal(report.totals.lines, 0);
  assert.equal(report.totals.returns, 0);
  assert.equal(report.totals.qty, 0);
  assert.equal(report.totals.amount_paisa, 0);
});
