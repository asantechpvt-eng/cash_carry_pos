// Tests for lib/retail-price-history-store.ts (price change history,
// owner Dec 8, 2026): one entry per changed price field, old vs new
// side by side, with the legacy backfill rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildPriceHistoryEntries,
  fetchPriceChangeHistory,
  type NormalizedPriceAuditRow,
} from "./retail-price-history-store.ts";

function row(over: Partial<NormalizedPriceAuditRow> = {}): NormalizedPriceAuditRow {
  return {
    id: "1",
    created_at: "2026-12-08T05:00:00.000Z",
    action: "retail.product.update",
    details: {},
    actor_user_id: "actor-1",
    actor_name: "Usman",
    product_id: "prod-1",
    sku: "RICE-5",
    name: "Basmati Rice 5kg",
    batch_no: null,
    new_retail: null,
    old_retail_explicit: null,
    ...over,
  };
}

test("create emits one initial-price entry with old null", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "10", action: "retail.product.create", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].field, "retail_price");
  assert.equal(entries[0].old_paisa, null);
  assert.equal(entries[0].new_paisa, 45000);
  assert.equal(entries[0].source, "Product form");
});

test("update with before/after emits one entry per changed field only", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "11",
      details: {
        before: { retail_price_paisa: 45000, wholesale_price_paisa: 42000, cost_paisa: 38000 },
        after: { retail_price_paisa: 50000, wholesale_price_paisa: 42000, cost_paisa: 39000 },
      },
      new_retail: 50000,
      old_retail_explicit: 45000,
    }),
  ]);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((e) => [e.field, e.old_paisa, e.new_paisa]),
    [
      ["retail_price", 45000, 50000],
      ["cost", 38000, 39000],
    ],
  );
});

test("update with before/after but nothing changed emits nothing", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "12",
      details: {
        before: { retail_price_paisa: 45000, wholesale_price_paisa: 42000, cost_paisa: 38000 },
        after: { retail_price_paisa: 45000, wholesale_price_paisa: 42000, cost_paisa: 38000 },
      },
      new_retail: 45000,
      old_retail_explicit: 45000,
    }),
  ]);
  assert.equal(entries.length, 0);
});

test("legacy update backfills the old price from the previous row", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "20", action: "retail.product.create", created_at: "2026-12-01T05:00:00.000Z", details: { retail_price_paisa: 40000 }, new_retail: 40000 }),
    row({ id: "21", created_at: "2026-12-05T05:00:00.000Z", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
  ]);
  assert.equal(entries.length, 2);
  const change = entries.find((e) => e.audit_id === 21)!;
  assert.equal(change.old_paisa, 40000);
  assert.equal(change.new_paisa, 45000);
});

test("legacy update with no predecessor is skipped, never guessed", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "22", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
  ]);
  assert.equal(entries.length, 0);
});

test("legacy update with the same price as its predecessor emits nothing", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "23", action: "retail.product.create", created_at: "2026-12-01T05:00:00.000Z", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
    row({ id: "24", created_at: "2026-12-02T05:00:00.000Z", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
  ]);
  // Only the create entry (initial price) remains.
  assert.equal(entries.length, 1);
  assert.equal(entries[0].audit_id, 23);
});

test("bulk update with before/after expands like the product form", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "30",
      action: "retail.price.bulk_update",
      details: {
        before: { retail_price_paisa: 10000, wholesale_price_paisa: 9000, cost_paisa: 8000 },
        after: { retail_price_paisa: 11000, wholesale_price_paisa: 9500, cost_paisa: 8000 },
      },
      new_retail: 11000,
      old_retail_explicit: 10000,
    }),
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].source, "Bulk prices");
  assert.deepEqual(
    entries.map((e) => e.field),
    ["retail_price", "wholesale_price"],
  );
});

test("batch cost edit emits a cost entry with the batch number", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "40",
      action: "retail.stock.batch_edit",
      batch_no: "B-12",
      details: { changes: { cost_paisa: { from: 38000, to: 39500 } } },
    }),
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].field, "cost");
  assert.equal(entries[0].old_paisa, 38000);
  assert.equal(entries[0].new_paisa, 39500);
  assert.equal(entries[0].batch_no, "B-12");
  assert.equal(entries[0].source, "Batch cost");
});

test("batch edit with unchanged cost emits nothing", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "41",
      action: "retail.stock.batch_edit",
      details: { changes: { cost_paisa: { from: 38000, to: 38000 } } },
    }),
  ]);
  assert.equal(entries.length, 0);
});

test("markdown emits a marked-price entry with the percent", () => {
  const entries = buildPriceHistoryEntries([
    row({
      id: "50",
      action: "retail.markdown.set",
      batch_no: "B-7",
      details: {
        markdown_percent: { from: 10, to: 20 },
        marked_price_paisa: { from: 40500, to: 36000 },
      },
    }),
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].field, "markdown");
  assert.equal(entries[0].old_paisa, 40500);
  assert.equal(entries[0].new_paisa, 36000);
  assert.equal(entries[0].old_percent, 10);
  assert.equal(entries[0].new_percent, 20);
  assert.equal(entries[0].source, "Markdown");
});

test("legacy markdown rows without from/to are skipped", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "51", action: "retail.markdown.set", details: { markdown_percent: 20 } }),
  ]);
  assert.equal(entries.length, 0);
});

test("unknown actions and rows without a product are skipped", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "60", action: "retail.sale.void", details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
    row({ id: "61", product_id: null, details: { retail_price_paisa: 45000 }, new_retail: 45000 }),
  ]);
  assert.equal(entries.length, 0);
});

test("entries come out newest first", () => {
  const entries = buildPriceHistoryEntries([
    row({ id: "70", action: "retail.product.create", created_at: "2026-12-01T05:00:00.000Z", details: { retail_price_paisa: 40000 }, new_retail: 40000 }),
    row({
      id: "71",
      created_at: "2026-12-08T05:00:00.000Z",
      details: {
        before: { retail_price_paisa: 40000, wholesale_price_paisa: 38000, cost_paisa: 35000 },
        after: { retail_price_paisa: 45000, wholesale_price_paisa: 38000, cost_paisa: 35000 },
      },
      new_retail: 45000,
      old_retail_explicit: 40000,
    }),
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].audit_id, 71);
  assert.equal(entries[1].audit_id, 70);
});

// Regression (Dec 8, 2026 staging drive): audit_log.entity_id is TEXT
// while products.id / stock_batches.id are UUID — a bare
// `p.id = a.entity_id` join makes Postgres fail the whole history
// query with "operator does not exist: uuid = text" (500 on every
// call). The joins must compare the UUID side as text.
test("fetch joins compare entity_id as text, never bare uuid = text", async () => {
  const seen: string[] = [];
  const client = {
    query: async (text: string) => {
      seen.push(text);
      return { rows: [] };
    },
  } as unknown as Parameters<typeof fetchPriceChangeHistory>[0];
  const out = await fetchPriceChangeHistory(
    client,
    "00000000-0000-0000-0000-000000000000",
    "2026-12-08",
    "2026-12-08",
    { productId: "11111111-1111-1111-1111-111111111111" },
  );
  assert.equal(out.rows.length, 0);
  assert.equal(out.total, 0);
  const main = seen[0];
  assert.match(main, /p\.id::text = a\.entity_id/);
  assert.match(main, /b\.id::text = a\.entity_id/);
  assert.doesNotMatch(main, /p\.id = a\.entity_id/);
  assert.doesNotMatch(main, /b\.id = a\.entity_id/);
});
