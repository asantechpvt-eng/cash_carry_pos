// Tests for lib/retail-reports-custom.ts (Custom Report Builder
// datasets, owner Dec 7, 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyItemStatus,
  computeAllItemsProfitLossPaisa,
  filterAllItemsRows,
  type AllItemsRow,
} from "./retail-reports-custom.ts";

function row(over: Partial<AllItemsRow>): AllItemsRow {
  return {
    id: "p1",
    sku: "SKU-1",
    barcode: null,
    name: "Rice",
    brand: null,
    category: null,
    base_unit: "piece",
    department_id: null,
    department_name: null,
    supplier_id: null,
    supplier_name: null,
    cost_paisa: 10000,
    average_cost_paisa: 10000,
    retail_price_paisa: 14500,
    wholesale_price_paisa: null,
    is_active: true,
    total_qty: 10,
    stock_value_paisa: 100000,
    profit_loss_paisa: 45000,
    status: "in",
    ...over,
  };
}

test("computeAllItemsProfitLossPaisa: retail value of stock on hand minus its cost", () => {
  // 10 pieces, retail Rs 145, stock cost Rs 1,000 → profit Rs 450.
  assert.equal(computeAllItemsProfitLossPaisa(14500, 10, 100000), 45000);
  // Stocked above the selling price → a loss (minus figure).
  assert.equal(computeAllItemsProfitLossPaisa(5000, 10, 70000), -20000);
  // Nothing on hand → no profit, no loss.
  assert.equal(computeAllItemsProfitLossPaisa(14500, 0, 0), 0);
  // Fractional qty (sold by weight): 0.250 kg at Rs 4,000/kg,
  // stock cost Rs 900 → profit Rs 100, paisa-exact.
  assert.equal(computeAllItemsProfitLossPaisa(400000, 0.25, 90000), 10000);
});

test("classifyItemStatus: 0 is out, at/below threshold is low, above is in", () => {
  assert.equal(classifyItemStatus(0, 5), "out");
  assert.equal(classifyItemStatus(-2, 5), "out");
  assert.equal(classifyItemStatus(5, 5), "low");
  assert.equal(classifyItemStatus(3, 5), "low");
  assert.equal(classifyItemStatus(6, 5), "in");
});

test("filterAllItemsRows narrows by item, supplier, department and status", () => {
  const rows = [
    row({ id: "p1", supplier_id: "s1", department_id: "d1", status: "in" }),
    row({ id: "p2", supplier_id: "s2", department_id: null, status: "low" }),
    row({ id: "p3", supplier_id: "s1", department_id: "d1", status: "out" }),
  ];
  assert.equal(filterAllItemsRows(rows, {}).length, 3);
  assert.deepEqual(
    filterAllItemsRows(rows, { itemId: "p2" }).map((r) => r.id),
    ["p2"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { supplierId: "s1" }).map((r) => r.id),
    ["p1", "p3"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { departmentId: "general" }).map((r) => r.id),
    ["p2"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { departmentId: "d1" }).map((r) => r.id),
    ["p1", "p3"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { status: "out" }).map((r) => r.id),
    ["p3"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { status: "all" }).map((r) => r.id),
    ["p1", "p2", "p3"],
  );
  assert.deepEqual(
    filterAllItemsRows(rows, { supplierId: "s1", status: "in" }).map(
      (r) => r.id,
    ),
    ["p1"],
  );
});
