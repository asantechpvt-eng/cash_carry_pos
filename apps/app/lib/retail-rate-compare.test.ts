// Supplier rate compare (owner Dec 8, 2026) — fetchRateCompare
// pins: posted GRNs only, one row per supplier (latest receipt),
// cheapest first, ties all cheapest, product-miss returns null.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { fetchRateCompare } from "./retail-rate-compare.ts";

const P1 = "66666666-6666-4666-8666-666666666666";
const SUP_A = "11111111-1111-4111-8111-111111111111";
const SUP_B = "22222222-2222-4222-8222-222222222222";
const SUP_C = "33333333-3333-4333-8333-333333333333";

function fakeClient(
  productRow: Record<string, unknown> | null,
  rateRows: Record<string, unknown>[],
) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      if (/FROM products/.test(sql)) {
        return { rowCount: productRow ? 1 : 0, rows: productRow ? [productRow] : [] };
      }
      return { rowCount: rateRows.length, rows: rateRows };
    },
  } as unknown as PoolClient;
  return { client, seen };
}

const PRODUCT = {
  id: P1,
  name: "Basmati Rice 5kg",
  sku: "BAS-5KG",
  barcode: "8961103602015",
  cost_paisa: 145000,
  retail_price_paisa: 165000,
};

function rateRow(over: Record<string, unknown>) {
  return {
    supplier_id: SUP_A,
    supplier_name: "Supplier A",
    last_cost_paisa: 140000,
    lowest_cost_paisa: 135000,
    last_date: "2026-12-01",
    last_qty: 10,
    last_grn_no: "GRN-1",
    purchases: 3,
    ...over,
  };
}

test("fetchRateCompare returns null when the product does not exist", async () => {
  const { client, seen } = fakeClient(null, []);
  assert.equal(await fetchRateCompare(client, P1), null);
  assert.equal(seen.length, 1);
});

test("fetchRateCompare reads posted GRNs only, one latest row per supplier", async () => {
  const { client, seen } = fakeClient(PRODUCT, [
    rateRow({ supplier_id: SUP_B, supplier_name: "Supplier B", last_cost_paisa: 150000 }),
    rateRow({ supplier_id: SUP_A, supplier_name: "Supplier A", last_cost_paisa: 140000 }),
  ]);
  const res = await fetchRateCompare(client, P1);
  assert.ok(res);
  assert.equal(res.product.name, "Basmati Rice 5kg");
  assert.equal(res.product.cost_paisa, 145000);
  assert.deepEqual(seen[1].params, [P1]);
  const { sql } = seen[1];
  assert.match(sql, /JOIN retail_grns g/);
  assert.match(sql, /g\.status = 'posted'/);
  assert.match(sql, /DISTINCT ON \(g\.supplier_id\)/);
  assert.match(sql, /g\.supplier_id IS NOT NULL/);
  assert.match(sql, /i\.cost_paisa IS NOT NULL/);
  assert.match(sql, /MIN\(i3\.cost_paisa\)/);
});

test("fetchRateCompare sorts cheapest first and marks ties cheapest", async () => {
  const { client } = fakeClient(PRODUCT, [
    rateRow({ supplier_id: SUP_A, supplier_name: "Supplier A", last_cost_paisa: 150000 }),
    rateRow({ supplier_id: SUP_B, supplier_name: "Supplier B", last_cost_paisa: 140000 }),
    rateRow({ supplier_id: SUP_C, supplier_name: "Supplier C", last_cost_paisa: 140000 }),
  ]);
  const res = await fetchRateCompare(client, P1);
  assert.ok(res);
  assert.deepEqual(
    res.rates.map((r) => r.supplier_name),
    ["Supplier B", "Supplier C", "Supplier A"],
  );
  assert.deepEqual(
    res.rates.map((r) => r.cheapest),
    [true, true, false],
  );
});

test("fetchRateCompare returns an empty rate list when nothing was ever bought", async () => {
  const { client } = fakeClient(PRODUCT, []);
  const res = await fetchRateCompare(client, P1);
  assert.ok(res);
  assert.deepEqual(res.rates, []);
});
