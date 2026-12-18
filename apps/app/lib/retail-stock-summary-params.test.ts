import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchStockSummary } from "./retail-stock-store.ts";
import type { BranchStockScope } from "./branch-stock.ts";

// Regression (Dec 18, Counter History 500): the dashboard with a
// branch picked (owner Branch 1) died with Postgres
// `bind message supplies 2 parameters, but prepared statement ""
// requires 3`. fetchStockSummary's low-items query hardcoded
// params.slice(0, 2) from the unscoped era; the branch-scoped agg
// subquery binds one extra param (the location-id array), shifting
// the threshold to $3. Plain dashboard (branch=all, unscoped)
// worked, which is why only the branch-scoped page 500'd.
// Pin: every query fetchStockSummary issues binds exactly as many
// values as its highest $n placeholder, scoped and unscoped.
async function captureQueries(scope: BranchStockScope | null) {
  const calls: { text: string; values: unknown[] }[] = [];
  const client = {
    query: async (text: string, values: unknown[] = []) => {
      calls.push({ text, values: [...values] });
      return {
        rows: [
          {
            total_products: 0,
            stock_value_paisa: 0,
            retail_value_paisa: 0,
            wholesale_value_paisa: 0,
            low_stock_count: 0,
            expiring_soon_count: 0,
            expired_count: 0,
            name: "x",
            total_qty: 0,
            base_unit: "pcs",
            nearest_expiry: "2026-12-20",
          },
        ],
      };
    },
  };
  await fetchStockSummary(
    client as never,
    "2026-12-18",
    5,
    scope,
  );
  return calls;
}

function assertParamCounts(calls: { text: string; values: unknown[] }[]) {
  assert.equal(calls.length, 3, "totals + low items + expiring items");
  for (const { text, values } of calls) {
    const placeholders = [...text.matchAll(/\$(\d+)/g)].map((m) =>
      Number(m[1]),
    );
    const required = Math.max(0, ...placeholders);
    assert.equal(
      values.length,
      required,
      `bind supplies ${values.length}, statement requires ${required}: ${text.slice(0, 120)}`,
    );
  }
}

test("fetchStockSummary unscoped: param counts match placeholders", async () => {
  assertParamCounts(await captureQueries(null));
});

test("fetchStockSummary branch-scoped (locations + null pool): param counts match", async () => {
  const calls = await captureQueries({
    scoped: true,
    branchId: "branch-1",
    locationIds: ["loc-1"],
    includeNullPool: true,
  });
  assertParamCounts(calls);
  // Low-items query binds [today, locationIds, threshold] — the
  // threshold is $3, not $2.
  assert.deepEqual(calls[1].values, ["2026-12-18", ["loc-1"], 5]);
});

test("fetchStockSummary branch-scoped (locations, no null pool): param counts match", async () => {
  assertParamCounts(
    await captureQueries({
      scoped: true,
      branchId: "branch-2",
      locationIds: ["loc-2"],
      includeNullPool: false,
    }),
  );
});

test("fetchStockSummary branch-scoped (no locations, AND FALSE): param counts match", async () => {
  assertParamCounts(
    await captureQueries({
      scoped: true,
      branchId: "branch-3",
      locationIds: [],
      includeNullPool: false,
    }),
  );
});
