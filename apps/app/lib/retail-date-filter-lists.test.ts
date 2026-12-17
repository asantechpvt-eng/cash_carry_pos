// Date filter on the lists that were missing it (owner Dec 17,
// 2026): Purchase Orders + Stock Transfers filter on created_at in
// SQL before their list caps (a client filter over the capped page
// would silently miss older rows), and Top Selling accepts an
// exact From/To window. Recording fake clients — the SQL clause +
// bound values are the proof, same style as
// retail-top-selling-store.test.ts. Shift-date bucketing
// (07:00-03:00) must be the same expression purchases/sales use.
import test from "node:test";
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { fetchPoList } from "./retail-purchase-orders-store.ts";
import { fetchTransferList } from "./retail-transfer-store.ts";
import { fetchTopSelling } from "./retail-top-selling-store.ts";
import { topSellingExportTable } from "./retail-export.ts";

function recordingClient(rowsFor: (text: string) => Record<string, unknown>[]) {
  const queries: { text: string; values: unknown[] }[] = [];
  const client = {
    async query(text: string, values: unknown[] = []) {
      queries.push({ text, values: [...values] });
      return { rows: rowsFor(text), rowCount: rowsFor(text).length };
    },
  } as unknown as PoolClient;
  return { client, queries };
}

test("purchase orders: From/To bounds run in SQL before the LIMIT, shift-date bucketed", async () => {
  const { client, queries } = recordingClient(() => []);
  await fetchPoList(client, { from: "2026-12-01", to: "2026-12-17" });
  assert.equal(queries.length, 1);
  const q = queries[0];
  assert.ok(q.text.includes("AT TIME ZONE 'Asia/Karachi'"), "shift-date bucketing");
  assert.ok(q.text.includes(">= $1::date"));
  assert.ok(q.text.includes("<= $2::date"));
  assert.ok(
    q.text.indexOf("::date") < q.text.indexOf("LIMIT"),
    "date clause before the cap",
  );
  assert.deepEqual(q.values, ["2026-12-01", "2026-12-17", 50]);
});

test("purchase orders: no range = All time, no date clause (old view unchanged)", async () => {
  const { client, queries } = recordingClient(() => []);
  await fetchPoList(client, {});
  assert.ok(!queries[0].text.includes("::date"));
  assert.deepEqual(queries[0].values, [50]);
});

test("purchase orders: one-sided bound still applies", async () => {
  const { client, queries } = recordingClient(() => []);
  await fetchPoList(client, { from: "2026-12-17" });
  assert.ok(queries[0].text.includes(">= $1::date"));
  assert.ok(!queries[0].text.includes("<= $"));
  assert.deepEqual(queries[0].values, ["2026-12-17", 50]);
});

test("transfers: From/To bounds run in SQL before the LIMIT, shift-date bucketed", async () => {
  const { client, queries } = recordingClient(() => []);
  await fetchTransferList(client, { from: "2026-12-16", to: "2026-12-16" });
  const q = queries[0];
  assert.ok(q.text.includes("t.created_at AT TIME ZONE 'Asia/Karachi'"));
  assert.ok(q.text.includes("$3::date IS NULL OR"));
  assert.ok(q.text.includes("$4::date IS NULL OR"));
  assert.ok(q.text.indexOf("$3::date") < q.text.indexOf("LIMIT 100"));
  assert.deepEqual(q.values, [null, null, "2026-12-16", "2026-12-16"]);
});

test("transfers: no range binds NULL bounds (All time, old view unchanged)", async () => {
  const { client, queries } = recordingClient(() => []);
  await fetchTransferList(client);
  assert.deepEqual(queries[0].values, [null, null, null, null]);
});

test("top selling: exact From/To window wins over days; daily rate uses window length", async () => {
  const { client, queries } = recordingClient((text) => {
    if (text.includes("FROM retail_sale_items")) {
      return [
        {
          product_id: "p1",
          product_name: "Tea",
          sale_id: "s1",
          base_qty: 14,
          line_total_paisa: 1400,
          cost_paisa: 80,
          category: "Grocery",
        },
      ];
    }
    if (text.includes("FROM stock_batches")) {
      return [{ product_id: "p1", qty: 7 }];
    }
    return [];
  });
  // Yesterday-only style window: 2 days, 14 units -> 7/day,
  // 7 in stock -> 1 day of cover. Formula unchanged, window exact.
  const report = await fetchTopSelling(client, {
    tenantId: "t1",
    days: 30,
    limit: 20,
    from: "2026-12-16",
    to: "2026-12-17",
  });
  assert.equal(report.from, "2026-12-16");
  assert.equal(report.to, "2026-12-17");
  assert.equal(report.days, 2);
  assert.equal(report.rows[0].daily_rate, 7);
  assert.equal(report.rows[0].days_cover, 1);
  const sales = queries.find((q) => q.text.includes("FROM retail_sale_items"));
  assert.ok(sales);
  assert.deepEqual(sales.values.slice(0, 2), ["2026-12-16", "2026-12-17"]);
});

test("top selling: no From/To keeps the Last-N-days window", async () => {
  const { client } = recordingClient(() => []);
  const report = await fetchTopSelling(client, {
    tenantId: "t1",
    days: 30,
    limit: 20,
  });
  assert.equal(report.days, 30);
  assert.equal(report.rows.length, 0);
});

test("top selling export title carries the exact range when picked", () => {
  const ranged = topSellingExportTable([], 1, "2026-12-16");
  assert.equal(ranged.title, "Top Selling Products — 2026-12-16");
  const lastDays = topSellingExportTable([], 30);
  assert.equal(lastDays.title, "Top Selling Products — Last 30 Days");
});
