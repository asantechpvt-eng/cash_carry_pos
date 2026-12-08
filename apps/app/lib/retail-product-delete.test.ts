// Permanent product delete (owner Dec 8, 2026 ~19:37 PKT).
// Drives the real store against a fake PoolClient that records
// every query: the delete must stamp history snapshots BEFORE the
// product row goes, remove the product's schemes, prune bundle
// lines, refuse bakery-blocked products without deleting, and
// report missing products. The SQL-level proof (FK SET NULL,
// cascades, bill totals unchanged) is the staging drive.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import {
  deleteProductPermanently,
  fetchProductDeletePreview,
} from "./retail-product-delete-store.ts";

type Row = Record<string, unknown>;

interface FakeState {
  product: Row | null;
  bakeryBlockers: number;
  bundles: Row[];
}

function fakeClient(state: FakeState) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const client = {
    async query(sql: string, params: unknown[] = []) {
      queries.push({ sql, params });
      const s = sql.replace(/\s+/g, " ").trim();
      if (s.startsWith("SELECT id, name, sku, cost_paisa FROM products")) {
        return state.product
          ? { rows: [state.product], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (s.startsWith("SELECT id, name, sku, barcode, base_unit, is_active")) {
        return state.product
          ? {
              rows: [
                {
                  id: state.product.id,
                  name: state.product.name,
                  sku: state.product.sku,
                  barcode: "123456789012",
                  base_unit: "pc",
                  is_active: true,
                },
              ],
              rowCount: 1,
            }
          : { rows: [], rowCount: 0 };
      }
      if (s.includes("FROM stock_batches WHERE product_id")) {
        return {
          rows: [{ qty: "15", value_paisa: "150000", batches: 2 }],
          rowCount: 1,
        };
      }
      if (s.includes("GROUP BY COALESCE(br.name")) {
        return {
          rows: [
            { branch_name: "Branch 1", qty: "10", value_paisa: "100000" },
            { branch_name: "Branch 2", qty: "5", value_paisa: "50000" },
          ],
          rowCount: 2,
        };
      }
      if (s.includes("AS sale_lines")) {
        return {
          rows: [{ sale_lines: 3, grn_lines: 1, schemes: 1 }],
          rowCount: 1,
        };
      }
      if (s.includes("FROM pg_class")) {
        return { rows: [{ table_name: "bakery_recipes" }], rowCount: 1 };
      }
      if (s.includes("count(*)::int AS n FROM bakery_recipes")) {
        return { rows: [{ n: state.bakeryBlockers }], rowCount: 1 };
      }
      if (s.startsWith("DELETE FROM retail_schemes WHERE config->>'productId'")) {
        return { rows: [], rowCount: 1 };
      }
      if (s.startsWith("SELECT id, config FROM retail_schemes")) {
        return { rows: state.bundles, rowCount: state.bundles.length };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { client: client as unknown as PoolClient, queries };
}

const PRODUCT = { id: "p1", name: "TEST Soap", sku: "99001", cost_paisa: 10000 };

test("preview shows stock qty/value per branch and history counts", async () => {
  const { client } = fakeClient({ product: PRODUCT, bakeryBlockers: 0, bundles: [] });
  const preview = await fetchProductDeletePreview(client, "p1");
  assert.ok(preview);
  assert.equal(preview.stock_qty, 15);
  assert.equal(preview.stock_value_paisa, 150000);
  assert.deepEqual(
    preview.branches.map((b) => b.branch_name),
    ["Branch 1", "Branch 2"],
  );
  assert.equal(preview.sale_lines, 3);
  assert.equal(preview.bakery_blockers, 0);
});

test("preview of a missing product is null", async () => {
  const { client } = fakeClient({ product: null, bakeryBlockers: 0, bundles: [] });
  assert.equal(await fetchProductDeletePreview(client, "nope"), null);
});

test("delete stamps snapshots before deleting the product row", async () => {
  const { client, queries } = fakeClient({
    product: PRODUCT,
    bakeryBlockers: 0,
    bundles: [],
  });
  const outcome = await deleteProductPermanently(client, "p1");
  assert.equal(outcome.status, "deleted");
  const sqls = queries.map((q) => q.sql.replace(/\s+/g, " ").trim());
  const deleteIdx = sqls.findIndex((s) => s.startsWith("DELETE FROM products"));
  assert.ok(deleteIdx > 0, "product delete issued");
  for (const table of [
    "retail_sale_items",
    "retail_sale_batches",
    "retail_sale_return_batches",
    "retail_grn_items",
    "retail_stock_count_lines",
    "retail_purchase_return_lines",
  ]) {
    const stampIdx = sqls.findIndex((s) => s.startsWith(`UPDATE ${table}`));
    assert.ok(stampIdx >= 0 && stampIdx < deleteIdx, `${table} stamped before delete`);
  }
  const schemeIdx = sqls.findIndex((s) =>
    s.startsWith("DELETE FROM retail_schemes WHERE config->>'productId'"),
  );
  assert.ok(schemeIdx >= 0 && schemeIdx < deleteIdx, "own schemes removed before delete");
});

test("bundle schemes lose the product line; empty bundles are removed", async () => {
  const { client, queries } = fakeClient({
    product: PRODUCT,
    bakeryBlockers: 0,
    bundles: [
      { id: "s1", config: { lines: [{ productId: "p1", qty: 1 }, { productId: "p2", qty: 2 }] } },
      { id: "s2", config: { lines: [{ productId: "p1", qty: 1 }] } },
    ],
  });
  const outcome = await deleteProductPermanently(client, "p1");
  assert.equal(outcome.status, "deleted");
  if (outcome.status === "deleted") assert.equal(outcome.schemesRemoved, 2);
  const update = queries.find((q) =>
    q.sql.replace(/\s+/g, " ").includes("UPDATE retail_schemes SET config"),
  );
  assert.ok(update, "surviving bundle updated");
  const config = JSON.parse(update.params[1] as string) as {
    lines: { productId: string }[];
  };
  assert.deepEqual(config.lines, [{ productId: "p2", qty: 2 }]);
  assert.ok(
    queries.some((q) =>
      q.sql.replace(/\s+/g, " ").includes("DELETE FROM retail_schemes WHERE id"),
    ),
    "empty bundle deleted",
  );
});

test("bakery-used product is refused and nothing is deleted", async () => {
  const { client, queries } = fakeClient({
    product: PRODUCT,
    bakeryBlockers: 2,
    bundles: [],
  });
  const outcome = await deleteProductPermanently(client, "p1");
  assert.equal(outcome.status, "blocked");
  assert.ok(
    !queries.some((q) => q.sql.replace(/\s+/g, " ").trim().startsWith("DELETE")),
    "no DELETE issued for a blocked product",
  );
});

test("missing product reports missing, deletes nothing", async () => {
  const { client, queries } = fakeClient({
    product: null,
    bakeryBlockers: 0,
    bundles: [],
  });
  const outcome = await deleteProductPermanently(client, "nope");
  assert.equal(outcome.status, "missing");
  assert.ok(
    !queries.some((q) => q.sql.replace(/\s+/g, " ").trim().startsWith("DELETE")),
  );
});
