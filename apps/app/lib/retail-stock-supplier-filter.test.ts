// Stock Nimbus filter (owner Dec 7, 2026) — supplier filter.
// fetchSupplierProductIds: a product matches when it has >=1
// on-hand batch received from the supplier. stock_batches carries
// no supplier, so the link is product + batch_no to a POSTED GRN
// line (retail_grn_items -> retail_grns.supplier_id).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { fetchSupplierProductIds } from "./retail-stock-store.ts";

const SUP1 = "13131313-1313-4131-8131-313131313131";
const P1 = "66666666-6666-4666-8666-666666666666";
const P2 = "77777777-7777-4777-8777-777777777777";

function fakeClient(rows: { product_id: string }[]) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      return { rows };
    },
  } as unknown as PoolClient;
  return { client, seen };
}

test("fetchSupplierProductIds returns the distinct products from posted GRNs of that supplier", async () => {
  const { client, seen } = fakeClient([
    { product_id: P1 },
    { product_id: P2 },
    { product_id: P1 },
  ]);
  const ids = await fetchSupplierProductIds(client, SUP1);
  assert.deepEqual([...ids].sort(), [P1, P2].sort());
  assert.equal(seen.length, 1);
  const { sql, params } = seen[0];
  assert.deepEqual(params, [SUP1]);
  assert.match(sql, /FROM stock_batches b/);
  assert.match(sql, /JOIN retail_grn_items i/);
  assert.match(sql, /i\.batch_no = b\.batch_no/);
  assert.match(sql, /JOIN retail_grns g/);
  assert.match(sql, /g\.supplier_id = \$1/);
  assert.match(sql, /g\.status = 'posted'/);
  assert.match(sql, /qty_on_hand > 0/);
});

test("fetchSupplierProductIds returns an empty set when nothing matches", async () => {
  const { client } = fakeClient([]);
  const ids = await fetchSupplierProductIds(client, SUP1);
  assert.equal(ids.size, 0);
});
