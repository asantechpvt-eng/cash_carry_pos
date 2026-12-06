// Unit tests for stock-health + suggested reorder (lib/retail-stock-health.ts, 060).
// Run: node --test lib/retail-stock-health.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ageingBucketKey,
  buildReorderSuggestions,
  buildSlowStockRows,
  findDeadStock,
  rankMovers,
  suggestReorder,
  summarizeAgeing,
  type ProductSalesFact,
} from "./retail-stock-health.ts";

const TODAY = "2026-10-19";

function fact(partial: Partial<ProductSalesFact>): ProductSalesFact {
  return {
    product_id: "p",
    sku: "SKU",
    name: "Product",
    base_unit: "piece",
    stock_qty: 10,
    stock_value_paisa: 10000,
    last_sale_date: TODAY,
    units_sold_30d: 30,
    ...partial,
  };
}

test("dead stock: stocked but unsold for >= threshold days, or never sold", () => {
  const facts = [
    fact({ product_id: "a", last_sale_date: "2026-07-01" }), // 110 days
    fact({ product_id: "b", last_sale_date: "2026-10-01" }), // 18 days
    fact({ product_id: "c", last_sale_date: null }),
    fact({ product_id: "d", last_sale_date: "2026-01-01", stock_qty: 0 }),
  ];
  const dead = findDeadStock(facts, 90, TODAY);
  assert.deepEqual(dead.map((d) => d.product_id), ["c", "a"]);
  assert.equal(dead[1].days_since_last_sale, 110);
});

test("movers rank by last-30-days units, zero sellers excluded", () => {
  const facts = [
    fact({ product_id: "a", units_sold_30d: 5 }),
    fact({ product_id: "b", units_sold_30d: 50 }),
    fact({ product_id: "c", units_sold_30d: 0 }),
  ];
  const { fast, slow } = rankMovers(facts);
  assert.deepEqual(fast.map((f) => f.product_id), ["b", "a"]);
  assert.deepEqual(slow.map((f) => f.product_id), ["a", "b"]);
});

test("ageing buckets group by batch age and value at cost", () => {
  assert.equal(ageingBucketKey(0), "0_30");
  assert.equal(ageingBucketKey(30), "0_30");
  assert.equal(ageingBucketKey(31), "31_90");
  assert.equal(ageingBucketKey(91), "over_90");
  const buckets = summarizeAgeing([
    { product_id: "a", qty_on_hand: 10, cost_paisa: 100, received_date: "2026-10-10" },
    { product_id: "a", qty_on_hand: 5, cost_paisa: 200, received_date: "2026-08-01" },
    { product_id: "b", qty_on_hand: 2, cost_paisa: 500, received_date: "2026-01-01" },
    { product_id: "b", qty_on_hand: 0, cost_paisa: 500, received_date: "2026-01-01" },
  ], TODAY);
  assert.deepEqual(buckets.map((b) => [b.key, b.qty, b.value_paisa]), [
    ["0_30", 10, 1000],
    ["31_90", 5, 1000],
    ["over_90", 2, 1000],
  ]);
});

test("suggested reorder = ceil(velocity x lead days - stock), floored at 0", () => {
  // 60 sold in 30 days = 2/day; lead 7 => need 14; stock 10 => suggest 4.
  const s = suggestReorder(fact({ units_sold_30d: 60, stock_qty: 10 }), 7);
  assert.equal(s.avg_daily_sales, 2);
  assert.equal(s.days_of_stock_left, 5);
  assert.equal(s.suggested_reorder_qty, 4);
  // Plenty of stock => no suggestion.
  assert.equal(suggestReorder(fact({ units_sold_30d: 60, stock_qty: 100 }), 7).suggested_reorder_qty, 0);
  // No recent sales => no velocity, no suggestion, days left unknown.
  const idle = suggestReorder(fact({ units_sold_30d: 0, stock_qty: 3 }), 7);
  assert.equal(idle.suggested_reorder_qty, 0);
  assert.equal(idle.days_of_stock_left, null);
  const list = buildReorderSuggestions([
    fact({ product_id: "a", units_sold_30d: 60, stock_qty: 10 }),
    fact({ product_id: "b", units_sold_30d: 60, stock_qty: 100 }),
  ], 7);
  assert.deepEqual(list.map((x) => x.product_id), ["a"]);
});

test("slow stock rows (T9 3.7): dead first (never-sold, longest idle), then slowest sellers, deduped", () => {
  const rows = buildSlowStockRows(
    [
      fact({ product_id: "never", name: "Never Sold", last_sale_date: null, units_sold_30d: 0, stock_qty: 5 }),
      fact({ product_id: "idle", name: "Idle 120d", last_sale_date: "2026-06-21", units_sold_30d: 0, stock_qty: 8 }),
      fact({ product_id: "slow1", name: "Slow One", last_sale_date: "2026-10-10", units_sold_30d: 1, stock_qty: 20 }),
      fact({ product_id: "slow3", name: "Slow Three", last_sale_date: "2026-10-15", units_sold_30d: 3, stock_qty: 4 }),
      fact({ product_id: "fast", name: "Fast", last_sale_date: TODAY, units_sold_30d: 50, stock_qty: 2 }),
      fact({ product_id: "empty", name: "Empty Shelf", last_sale_date: null, units_sold_30d: 0, stock_qty: 0 }),
    ],
    90,
    TODAY,
  );
  // Dead: never-sold first, then idle (120 days >= 90). Then slow
  // sellers fewest-units first. Fast seller still appears (it sold,
  // just slowest-tail includes it last); empty shelf never does.
  assert.deepEqual(rows.map((r) => r.product_id), ["never", "idle", "slow1", "slow3", "fast"]);
  assert.equal(rows[0].dead, true);
  assert.equal(rows[0].days_since_last_sale, null);
  assert.equal(rows[1].dead, true);
  assert.equal(rows[1].days_since_last_sale, 120);
  assert.equal(rows[2].dead, false);
  assert.equal(rows[2].days_since_last_sale, 9);
});

test("slow stock rows: limit caps the list, dead keeps priority", () => {
  const rows = buildSlowStockRows(
    [
      fact({ product_id: "a", last_sale_date: null, units_sold_30d: 0 }),
      fact({ product_id: "b", last_sale_date: TODAY, units_sold_30d: 1 }),
      fact({ product_id: "c", last_sale_date: TODAY, units_sold_30d: 2 }),
    ],
    90,
    TODAY,
    2,
  );
  assert.deepEqual(rows.map((r) => r.product_id), ["a", "b"]);
});
