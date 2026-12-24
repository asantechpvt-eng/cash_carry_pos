import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendSyncHistory,
  buildSyncHistoryEntry,
  categoryForPushedRow,
  filterSyncHistory,
  parseSyncHistory,
  pullCountsByCategory,
  syncPeriodRange,
} from "./sync-history.mjs";

test("pushed rows map to popup categories", () => {
  assert.equal(categoryForPushedRow({ entity: "sale" }), "sales");
  assert.equal(
    categoryForPushedRow({ entity: "master", payload: { table: "products" } }),
    "products",
  );
  assert.equal(categoryForPushedRow(null), null);
});

test("pull counts fold per-table into categories, plumbing skipped", () => {
  const out = pullCountsByCategory({
    products: 40,
    product_units: 10,
    tenants: 1,
    branches: 2,
    customers: 0,
    stock_batches: 5,
  });
  assert.equal(out.products, 50);
  assert.equal(out.stock, 5);
  assert.equal(out.customers, undefined);
  assert.equal(out.settings, undefined);
});

test("entry cleans counts and totals them", () => {
  const e = buildSyncHistoryEntry({
    at: "2026-12-24T10:00:00.000Z",
    mode: "selected",
    ok: true,
    sent: { sales: 3, products: 0, stock: -2 },
    received: { products: 12.9 },
    pendingAfter: 4,
  });
  assert.deepEqual(e.sent, { sales: 3 });
  assert.deepEqual(e.received, { products: 12 });
  assert.equal(e.sentTotal, 3);
  assert.equal(e.receivedTotal, 12);
  assert.equal(e.pendingAfter, 4);
});

test("quiet successful runs are not recorded; failed ones are", () => {
  const quiet = buildSyncHistoryEntry({ ok: true, sent: {}, received: {} });
  const failed = buildSyncHistoryEntry({ ok: false, sent: {}, received: {}, error: "down" });
  assert.equal(appendSyncHistory([], quiet).length, 0);
  const withFail = appendSyncHistory([], failed);
  assert.equal(withFail.length, 1);
  assert.equal(withFail[0].error, "down");
});

test("history is capped, newest first, and parses defensively", () => {
  let list = [];
  for (let i = 0; i < 5; i++) {
    list = appendSyncHistory(list, buildSyncHistoryEntry({
      at: new Date(2026, 11, 24, i).toISOString(),
      sent: { sales: 1 },
    }), 3);
  }
  assert.equal(list.length, 3);
  assert.equal(parseSyncHistory("not json").length, 0);
  assert.equal(parseSyncHistory(JSON.stringify(list)).length, 3);
});

test("period presets: today, yesterday, week, month, custom", () => {
  const now = new Date(2026, 11, 24, 15, 30); // Dec 24, 2026 local
  const today = syncPeriodRange("today", now);
  assert.equal(new Date(today.from).getDate(), 24);
  assert.equal(today.to, null);
  const y = syncPeriodRange("yesterday", now);
  assert.equal(new Date(y.from).getDate(), 23);
  assert.equal(new Date(y.to).getDate(), 24);
  const week = syncPeriodRange("week", now);
  assert.equal(new Date(week.from).getDate(), 18);
  const month = syncPeriodRange("month", now);
  assert.equal(new Date(month.from).getDate(), 1);
  const custom = syncPeriodRange("custom", now, { from: "2026-12-01", to: "2026-12-10" });
  assert.equal(new Date(custom.from).getDate(), 1);
  assert.equal(new Date(custom.to).getDate(), 11);
  assert.deepEqual(syncPeriodRange("all", now), { from: null, to: null });
});

test("filter honours period, direction and category together", () => {
  const entries = [
    buildSyncHistoryEntry({ at: new Date(2026, 11, 24, 9).toISOString(), sent: { sales: 2 }, received: { products: 5 } }),
    buildSyncHistoryEntry({ at: new Date(2026, 11, 23, 9).toISOString(), sent: { sales: 7 }, received: {} }),
    buildSyncHistoryEntry({ at: new Date(2026, 11, 24, 10).toISOString(), sent: {}, received: { stock: 4 } }),
  ];
  const today = syncPeriodRange("today", new Date(2026, 11, 24, 12));
  const f = filterSyncHistory(entries, { ...today });
  assert.equal(f.rows.length, 2);
  assert.equal(f.sentTotal, 2);
  assert.equal(f.receivedTotal, 9);
  const up = filterSyncHistory(entries, { direction: "up" });
  assert.equal(up.receivedTotal, 0);
  assert.equal(up.sentTotal, 9);
  const sales = filterSyncHistory(entries, { category: "sales" });
  assert.equal(sales.rows.length, 2);
  assert.equal(sales.sentTotal, 9);
  assert.equal(sales.receivedTotal, 0);
});
