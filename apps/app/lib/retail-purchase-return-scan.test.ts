// Unit tests for scan purchase-return lines.
// Run: node --test lib/retail-purchase-return-scan.test.ts (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addReturnScan,
  returnLineOverStock,
  type ReturnScanProduct,
} from "./retail-purchase-return-scan.ts";

const B1 = "11111111-1111-4111-8111-111111111111";
const product = (over: Partial<ReturnScanProduct> = {}): ReturnScanProduct => ({
  product_id: "p1",
  name: "Tapal Jar 200G",
  sku: "8961103602015",
  barcode: "8961103602015",
  base_unit: "piece",
  cost_paisa: 50000,
  stock_on_hand: 10,
  batches: [{ id: B1, batch_no: "B-1", qty_on_hand: 4, cost_paisa: 48000, expiry_date: null }],
  scan_factor: 1,
  scan_unit: null,
  ...over,
});

test("scan adds a line, re-scan grows qty by one", () => {
  const first = addReturnScan([], product());
  assert.equal(first.error, null);
  assert.equal(first.lines.length, 1);
  assert.equal(first.lines[0].qty, 1);
  const second = addReturnScan(first.lines, product());
  assert.equal(second.lines.length, 1);
  assert.equal(second.lines[0].qty, 2);
});

test("carton barcode scan adds its factor in base units", () => {
  const r = addReturnScan([], product({ scan_factor: 6, scan_unit: "Carton" }));
  assert.equal(r.error, null);
  assert.equal(r.lines[0].qty, 6);
  const again = addReturnScan(r.lines, product({ scan_factor: 6, scan_unit: "Carton" }));
  assert.ok(again.error?.includes("Only 10"));
  assert.equal(again.lines[0].qty, 6);
});

test("scan past stock is blocked, lines unchanged", () => {
  const r = addReturnScan([], product({ stock_on_hand: 0 }));
  assert.ok(r.error?.includes("Only 0"));
  assert.equal(r.lines.length, 0);
});

test("batch line caps at batch stock and uses batch cost", () => {
  const r = addReturnScan([], product({ scan_factor: 5 }), B1);
  assert.ok(r.error?.includes("Only 4"));
  const ok = addReturnScan([], product({ scan_factor: 4 }), B1);
  assert.equal(ok.error, null);
  assert.equal(ok.lines[0].cost_paisa, 48000);
  assert.equal(returnLineOverStock({ ...ok.lines[0], qty: 5 }), true);
  assert.equal(returnLineOverStock(ok.lines[0]), false);
});

test("different batch choice is its own line, pooled total still capped", () => {
  const pooled = addReturnScan([], product({ scan_factor: 8 }));
  const batched = addReturnScan(pooled.lines, product({ scan_factor: 4 }), B1);
  assert.ok(batched.error);
  assert.equal(batched.lines.length, 1);
});
