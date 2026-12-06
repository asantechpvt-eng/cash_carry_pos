// Unit tests for the bakery section-stock pure rules
// (lib/bakery-section-stock.ts, 169 — departments as sections).
// Run: npm test lib/bakery-section-stock.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateFromSlices,
  departmentBalanceFromMovements,
  parseSectionStockMovementBody,
  signedQtyForKind,
} from "./bakery-section-stock.ts";
import { fetchDepartmentBalances } from "./bakery-section-stock-store.ts";
import type { PoolClient } from "pg";

const MAIDA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("signedQtyForKind: issue adds, return/consume/wastage subtract, adjust keeps its sign", () => {
  assert.equal(signedQtyForKind("issue", 10), 10);
  assert.equal(signedQtyForKind("return", 3), -3);
  assert.equal(signedQtyForKind("consume", 5), -5);
  assert.equal(signedQtyForKind("wastage", 2), -2);
  assert.equal(signedQtyForKind("adjust", 4), 4);
  assert.equal(signedQtyForKind("adjust", -4), -4);
});

test("departmentBalanceFromMovements sums signed qty", () => {
  assert.equal(
    departmentBalanceFromMovements([
      { qty: 16 },
      { qty: -5 },
      { qty: -2 },
      { qty: 1 },
    ]),
    10,
  );
  assert.equal(departmentBalanceFromMovements([]), 0);
});

test("allocateFromSlices draws oldest first and reports the shortfall", () => {
  const slices = [
    { movementId: "m1", batchId: "b1", unitCostPaisa: 800, remainingQty: 10 },
    { movementId: "m2", batchId: "b2", unitCostPaisa: 900, remainingQty: 6 },
  ];
  const full = allocateFromSlices(slices, 12);
  assert.equal(full.allocatedQty, 12);
  assert.equal(full.shortfallQty, 0);
  assert.deepEqual(
    full.allocations.map((a) => [a.movementId, a.qty]),
    [
      ["m1", 10],
      ["m2", 2],
    ],
  );
  const short = allocateFromSlices(slices, 20);
  assert.equal(short.allocatedQty, 16);
  assert.equal(short.shortfallQty, 4);
  const none = allocateFromSlices([], 5);
  assert.equal(none.allocatedQty, 0);
  assert.equal(none.shortfallQty, 5);
  // A spent slice (remaining 0) is skipped, never allocated.
  const spent = allocateFromSlices(
    [
      { movementId: "m0", batchId: null, unitCostPaisa: null, remainingQty: 0 },
      { movementId: "m1", batchId: "b1", unitCostPaisa: 800, remainingQty: 4 },
    ],
    3,
  );
  assert.deepEqual(
    spent.allocations.map((a) => a.movementId),
    ["m1"],
  );
});

test("parseSectionStockMovementBody: issue/return/wastage need qty > 0, adjust needs countedQty >= 0", () => {
  const issue = parseSectionStockMovementBody({ productId: MAIDA, qty: 5 }, "issue");
  assert.ok(!issue.error);
  assert.equal(issue.movement.qty, 5);
  assert.equal(
    parseSectionStockMovementBody({ productId: MAIDA, qty: 0 }, "issue").error,
    "Quantity must be greater than zero",
  );
  assert.equal(
    parseSectionStockMovementBody({ productId: "not-a-uuid", qty: 1 }, "issue").error,
    "Choose the raw material",
  );
  const adjust = parseSectionStockMovementBody({ productId: MAIDA, countedQty: 0 }, "adjust");
  assert.ok(!adjust.error);
  assert.equal(adjust.movement.qty, 0);
  assert.equal(
    parseSectionStockMovementBody({ productId: MAIDA, countedQty: -1 }, "adjust").error,
    "Counted quantity must be zero or more",
  );
  assert.equal(
    parseSectionStockMovementBody({ productId: MAIDA }, "adjust").error,
    "Enter the counted quantity",
  );
});

// ---- Fake-client regression test: the unit column must be IN the SQL -------
// (Nov 10 2026 staging drive: fetchDepartmentBalances selected `p.unit`,
// but products carries the unit as `base_unit` — the sections list,
// section stock and my-section all 500'd with "column p.unit does not
// exist". The pure-rule tests above cannot catch a bad column name, so
// this test records the SQL and proves the real column is used.)
/** A fake PoolClient that answers canned rows and records the SQL. */
function fakeClient(
  handler: (sql: string, params: unknown[]) => { rows: Record<string, unknown>[] },
) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      const out = handler(sql, params);
      return { rows: out.rows, rowCount: out.rows.length };
    },
  } as unknown as PoolClient;
  return { client, seen };
}

test("fetchDepartmentBalances reads the unit from products.base_unit (not p.unit)", async () => {
  const { client, seen } = fakeClient((sql) => {
    if (sql.includes("FROM bakery_department_stock_movements") && sql.includes("JOIN products")) {
      return {
        rows: [{ product_id: MAIDA, name: "Maida", unit: "kg", balance_qty: "3" }],
      };
    }
    return { rows: [] };
  });
  const balances = await fetchDepartmentBalances(
    client,
    "tenant-1",
    "11111111-1111-1111-1111-111111111111",
  );
  assert.deepEqual(balances, [
    {
      productId: MAIDA,
      productName: "Maida",
      unit: "kg",
      balanceQty: 3,
      stockValuePaisa: 0,
    },
  ]);
  const balanceSql = seen.find((s) =>
    s.sql.includes("FROM bakery_department_stock_movements"),
  )?.sql;
  assert.ok(balanceSql, "balances query ran");
  assert.ok(
    balanceSql.includes("p.base_unit AS unit"),
    "balances query selects p.base_unit AS unit",
  );
  assert.ok(
    !balanceSql.includes("p.unit"),
    "balances query must not reference the nonexistent p.unit column",
  );
});
