// Branch scoping for the Top Selling ranking (Branch Switcher, owner
// Dec 8, 2026): a ?branch=<id> ranking counts only that branch's
// sales and only that branch's stock; "all" (null) stays pooled.
// The SQL clauses are the proof — the fake client records every
// query, and the rows it returns differ by the bound branch, so the
// ranking itself is proven branch-scoped too.
import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { fetchTopSelling } from "./retail-top-selling-store.ts";

type Row = Record<string, unknown>;

function makeClient() {
  const queries: { text: string; values: unknown[] }[] = [];
  const saleLines: Row[] = [
    {
      product_id: "p1",
      product_name: "Tea",
      sale_id: "s1",
      base_qty: 10,
      line_total_paisa: 1000,
      cost_paisa: 80,
      category: "Grocery",
    },
    {
      product_id: "p2",
      product_name: "Sugar",
      sale_id: "s2",
      base_qty: 5,
      line_total_paisa: 500,
      cost_paisa: 90,
      category: "Grocery",
    },
  ];
  const client = {
    async query(text: string, values: unknown[] = []) {
      queries.push({ text, values: [...values] });
      if (text.includes("FROM tenants")) {
        return { rows: [{ business_type: "retail" }] };
      }
      if (text.includes("FROM branches")) {
        return { rows: [{ id: "b1" }] };
      }
      if (text.includes("FROM stock_locations")) {
        return {
          rows: [
            { id: "loc-1", branch_id: "b1" },
            { id: "loc-2", branch_id: "b2" },
          ],
        };
      }
      if (text.includes("FROM retail_sale_items")) {
        // The bound branch (last value when scoped) decides which
        // branch's lines come back — the store's clause is what
        // narrows it in production; the fake mirrors the DB.
        const branch = values.includes("b1")
          ? "b1"
          : values.includes("b2")
            ? "b2"
            : null;
        const rows =
          branch === null
            ? saleLines
            : saleLines.filter((r) => (branch === "b1" ? r.product_id === "p1" : r.product_id === "p2"));
        return { rows };
      }
      if (text.includes("FROM stock_batches")) {
        const ids = (values[0] as string[]) ?? [];
        const stock: Record<string, number> = { p1: 10, p2: 3 };
        return {
          rows: ids
            .filter((id) => stock[id] !== undefined)
            .map((id) => ({ product_id: id, qty: stock[id] })),
        };
      }
      return { rows: [] };
    },
  } as unknown as PoolClient;
  return { client, queries };
}

test("top selling pooled: no branch clause on sales or stock", async () => {
  const { client, queries } = makeClient();
  const report = await fetchTopSelling(client, {
    tenantId: "t1",
    days: 30,
    limit: 20,
    branchId: null,
  });
  assert.equal(report.rows.length, 2);
  assert.equal(report.rows[0].product_id, "p1");
  assert.equal(report.rows[0].stock_qty, 10);
  const sales = queries.find((q) => q.text.includes("FROM retail_sale_items"));
  assert.ok(sales && !sales.text.includes("branch_id"));
  const stock = queries.find((q) => q.text.includes("FROM stock_batches"));
  assert.ok(stock && !stock.text.includes("location_id"));
});

test("top selling branch b1: only b1 sales, stock scoped to b1 locations", async () => {
  const { client, queries } = makeClient();
  const report = await fetchTopSelling(client, {
    tenantId: "t1",
    days: 30,
    limit: 20,
    branchId: "b1",
  });
  assert.deepEqual(
    report.rows.map((r) => r.product_id),
    ["p1"],
  );
  assert.equal(report.rows[0].stock_qty, 10);
  const sales = queries.find((q) => q.text.includes("FROM retail_sale_items"));
  assert.ok(sales && sales.text.includes("s.branch_id = $"));
  assert.ok(sales.values.includes("b1"));
  const stock = queries.find((q) => q.text.includes("FROM stock_batches"));
  assert.ok(stock && stock.text.includes("location_id = ANY($2)"));
  // b1 IS the Main Branch, so the legacy NULL pool counts for it.
  assert.ok(stock.text.includes("OR location_id IS NULL"));
  assert.deepEqual(stock.values[1], ["loc-1"]);
});

test("top selling branch b2: only b2 sales, no NULL pool", async () => {
  const { client, queries } = makeClient();
  const report = await fetchTopSelling(client, {
    tenantId: "t1",
    days: 30,
    limit: 20,
    branchId: "b2",
  });
  assert.deepEqual(
    report.rows.map((r) => r.product_id),
    ["p2"],
  );
  assert.equal(report.rows[0].stock_qty, 3);
  const stock = queries.find((q) => q.text.includes("FROM stock_batches"));
  assert.ok(stock && stock.text.includes("location_id = ANY($2)"));
  assert.ok(!stock.text.includes("IS NULL"));
  assert.deepEqual(stock.values[1], ["loc-2"]);
});
