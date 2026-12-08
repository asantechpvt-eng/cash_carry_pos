// Unit tests for branch-scoped stock (lib/branch-stock.ts, 144/147,
// Phase B/D1, spec §3.1). The pure scope rules run without a
// database; the DB readers run against a fake client that records
// the SQL, so the test proves the location filter is IN the query
// (a Branch A sale can never even see Branch B's batches).
// Run: node --test lib/branch-stock.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  branchBatchWhereClause,
  branchOfLocation,
  crossBranchSaleRefused,
  effectiveActorBranchId,
  fetchBranchFefoBatches,
  filterBatchesToBranch,
  isBranchScopedBusinessType,
  isHeadOfficeRole,
  resolveBranchStockScope,
  resolveBranchStockScopePure,
  type BranchBatchRow,
  type BranchStockScope,
} from "./branch-stock.ts";
import type { PoolClient } from "pg";

const MAIN = "11111111-1111-1111-1111-111111111111";
const BRANCH_A = "22222222-2222-2222-2222-222222222222";
const BRANCH_B = "33333333-3333-3333-3333-333333333333";
const LOC_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const LOC_A2 = "aaaaaaaa-0000-aaaa-0000-aaaaaaaa0000";
const LOC_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

const LOCATIONS = [
  { id: LOC_A, branch_id: BRANCH_A },
  { id: LOC_A2, branch_id: BRANCH_A },
  { id: LOC_B, branch_id: BRANCH_B },
];

test("bakery, department_store AND retail are branch-scoped — restaurant and desi are not", () => {
  assert.equal(isBranchScopedBusinessType("bakery"), true);
  assert.equal(isBranchScopedBusinessType("department_store"), true);
  // (Dec 8, 2026 — owner order: Cash & Carry runs two branches.)
  assert.equal(isBranchScopedBusinessType("retail"), true);
  assert.equal(isBranchScopedBusinessType("restaurant"), false);
  assert.equal(isBranchScopedBusinessType("desi_restaurant"), false);
  assert.equal(isBranchScopedBusinessType(null), false);
});

test("retail resolves to its branch scope — never pooled, never another branch's locations", () => {
  // (Dec 8, 2026 — owner order: Cash & Carry runs two branches.)
  const scope = resolveBranchStockScopePure({
    businessType: "retail",
    branchId: BRANCH_A,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  assert.equal(scope.scoped, true);
  assert.deepEqual([...scope.locationIds].sort(), [LOC_A, LOC_A2].sort());
  assert.equal(scope.includeNullPool, false);
  assert.deepEqual(branchBatchWhereClause(scope, 2), {
    sql: " AND location_id = ANY($2)",
    params: [[LOC_A, LOC_A2]],
  });
  // A scoped filter keeps only the branch's own batches.
  const batches: BranchBatchRow[] = [
    { id: "1", qty_on_hand: 5, location_id: LOC_A },
    { id: "2", qty_on_hand: 7, location_id: LOC_B },
  ];
  assert.deepEqual(filterBatchesToBranch(batches, scope), [batches[0]]);
  // The Main Branch (Branch 1) keeps the legacy NULL pool.
  const mainScope = resolveBranchStockScopePure({
    businessType: "retail",
    branchId: MAIN,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  assert.equal(mainScope.scoped, true);
  assert.equal(mainScope.includeNullPool, true);
});

test("a scoped branch resolves to exactly its own locations", () => {
  const scopeA = resolveBranchStockScopePure({
    businessType: "bakery",
    branchId: BRANCH_A,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  assert.equal(scopeA.scoped, true);
  assert.deepEqual([...scopeA.locationIds].sort(), [LOC_A, LOC_A2].sort());
  // Branch A is not the Main Branch: the legacy NULL pool is not
  // its stock.
  assert.equal(scopeA.includeNullPool, false);

  const scopeMain = resolveBranchStockScopePure({
    businessType: "department_store",
    branchId: MAIN,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  assert.equal(scopeMain.scoped, true);
  assert.equal(scopeMain.includeNullPool, true);
});

test("a scoped tenant with no branch resolves unscoped (HO staff sell pooled)", () => {
  const scope = resolveBranchStockScopePure({
    businessType: "department_store",
    branchId: null,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  assert.equal(scope.scoped, false);
});

test("Branch A sale leaves Branch B stock exact (in-memory filter)", () => {
  const scopeA = resolveBranchStockScopePure({
    businessType: "bakery",
    branchId: BRANCH_A,
    mainBranchId: MAIN,
    locations: LOCATIONS,
  });
  const batches: BranchBatchRow[] = [
    { id: "a1", qty_on_hand: 10, location_id: LOC_A },
    { id: "a2", qty_on_hand: 4, location_id: LOC_A2 },
    { id: "b1", qty_on_hand: 99, location_id: LOC_B },
    { id: "null1", qty_on_hand: 50, location_id: null },
  ];
  const sellable = filterBatchesToBranch(batches, scopeA);
  assert.deepEqual(
    sellable.map((b) => b.id),
    ["a1", "a2"],
  );
  // The Branch B batch is untouched — exact, not "mostly".
  const bBatch = batches.find((b) => b.id === "b1");
  assert.equal(bBatch?.qty_on_hand, 99);
  // The legacy NULL pool is the Main Branch's, not Branch A's.
  assert.equal(sellable.some((b) => b.id === "null1"), false);

  // The Main Branch DOES see the NULL pool (and its own locations).
  const scopeMain = resolveBranchStockScopePure({
    businessType: "bakery",
    branchId: MAIN,
    mainBranchId: MAIN,
    locations: [{ id: LOC_A, branch_id: MAIN }],
  });
  const mainSellable = filterBatchesToBranch(batches, scopeMain);
  assert.deepEqual(
    mainSellable.map((b) => b.id),
    ["a1", "null1"],
  );
});

test("the WHERE clause binds the branch's locations as an array parameter", () => {
  const scopeA: BranchStockScope = {
    scoped: true,
    branchId: BRANCH_A,
    locationIds: [LOC_A, LOC_A2],
    includeNullPool: false,
  };
  const clause = branchBatchWhereClause(scopeA, 2);
  assert.equal(clause.sql, " AND location_id = ANY($2)");
  assert.deepEqual(clause.params, [[LOC_A, LOC_A2]]);

  // Main Branch: the NULL pool is included in the same clause.
  const scopeMain: BranchStockScope = {
    scoped: true,
    branchId: MAIN,
    locationIds: [LOC_A],
    includeNullPool: true,
  };
  const mainClause = branchBatchWhereClause(scopeMain, 2);
  assert.equal(
    mainClause.sql,
    " AND (location_id = ANY($2) OR location_id IS NULL)",
  );
  assert.deepEqual(mainClause.params, [[LOC_A]]);

  // A scoped branch with no locations sells NOTHING (AND FALSE —
  // never a silent fall back to the pooled query).
  const scopeEmpty: BranchStockScope = {
    scoped: true,
    branchId: BRANCH_B,
    locationIds: [],
    includeNullPool: false,
  };
  assert.deepEqual(branchBatchWhereClause(scopeEmpty, 2), {
    sql: " AND FALSE",
    params: [],
  });
});

test("cross-branch sale is refused with a plain message; HO staff are exempt", () => {
  const refused = crossBranchSaleRefused({
    businessType: "bakery",
    requestedBranchId: BRANCH_B,
    cashierBranchId: BRANCH_A,
  });
  assert.match(refused ?? "", /another branch/);
  assert.match(refused ?? "", /own branch/);
  // Same branch: allowed.
  assert.equal(
    crossBranchSaleRefused({
      businessType: "bakery",
      requestedBranchId: BRANCH_A,
      cashierBranchId: BRANCH_A,
    }),
    null,
  );
  // No explicit branch: the cashier's own branch, never a refusal.
  assert.equal(
    crossBranchSaleRefused({
      businessType: "department_store",
      requestedBranchId: null,
      cashierBranchId: BRANCH_A,
    }),
    null,
  );
  // HO staff (no branch on their user row) may sell for any branch.
  assert.equal(
    crossBranchSaleRefused({
      businessType: "bakery",
      requestedBranchId: BRANCH_B,
      cashierBranchId: null,
    }),
    null,
  );
  // Retail refuses too (Dec 8, 2026 — branch-wise stock; a Branch 1
  // cashier can never sell Branch 2 stock).
  assert.match(
    crossBranchSaleRefused({
      businessType: "retail",
      requestedBranchId: BRANCH_B,
      cashierBranchId: BRANCH_A,
    }) ?? "",
    /another branch/,
  );
  // ...but head-office roles are never refused — even when their
  // user row carries a branch_id (the live owner row does).
  assert.equal(
    crossBranchSaleRefused({
      businessType: "retail",
      requestedBranchId: BRANCH_B,
      cashierBranchId: BRANCH_A,
      role: "owner",
    }),
    null,
  );
  // Branch lock (owner Dec 8 ~14:46): a supervisor is bound like
  // every other staff member — only the owner may switch.
  assert.match(
    crossBranchSaleRefused({
      businessType: "retail",
      requestedBranchId: BRANCH_B,
      cashierBranchId: BRANCH_A,
      role: "supervisor",
    }) ?? "",
    /own branch/,
  );
  assert.equal(isHeadOfficeRole("owner"), true);
  assert.equal(isHeadOfficeRole("supervisor"), false);
  assert.equal(isHeadOfficeRole("cashier"), false);
  assert.equal(effectiveActorBranchId("owner", BRANCH_A), null);
  assert.equal(effectiveActorBranchId("cashier", BRANCH_A), BRANCH_A);
  assert.equal(effectiveActorBranchId("supervisor", BRANCH_A), BRANCH_A);
  // Non-owner with no branch defaults to Branch 1 (main), bound there.
  assert.equal(effectiveActorBranchId("supervisor", null, BRANCH_A), BRANCH_A);
  assert.equal(effectiveActorBranchId("cashier", null, BRANCH_A), BRANCH_A);
});

// ---- Fake-client tests: the filter must be IN the SQL -------------

/** A fake PoolClient that answers canned rows and records the SQL. */
function fakeClient(
  handler: (sql: string, params: unknown[]) => { rows: Record<string, unknown>[]; rowCount?: number },
) {
  const seen: { sql: string; params: unknown[] }[] = [];
  const client = {
    query: async (sql: string, params: unknown[] = []) => {
      seen.push({ sql, params });
      const out = handler(sql, params);
      return { rows: out.rows, rowCount: out.rowCount ?? out.rows.length };
    },
  } as unknown as PoolClient;
  return { client, seen };
}

test("resolveBranchStockScope reads business type, Main Branch and locations, then resolves pure", async () => {
  const { client } = fakeClient((sql) => {
    if (sql.includes("FROM tenants")) return { rows: [{ business_type: "bakery" }] };
    if (sql.includes("FROM branches")) return { rows: [{ id: MAIN }] };
    if (sql.includes("FROM stock_locations")) return { rows: LOCATIONS };
    return { rows: [] };
  });
  const scope = await resolveBranchStockScope(client, "tenant-1", BRANCH_A);
  assert.equal(scope.scoped, true);
  assert.deepEqual([...scope.locationIds].sort(), [LOC_A, LOC_A2].sort());
  assert.equal(scope.includeNullPool, false);
});

test("resolveBranchStockScope is scoped for a retail tenant and reads its locations", async () => {
  // (Dec 8, 2026 — owner order: Cash & Carry runs two branches.)
  const { client, seen } = fakeClient((sql) => {
    if (sql.includes("FROM tenants")) return { rows: [{ business_type: "retail" }] };
    if (sql.includes("FROM branches")) return { rows: [{ id: MAIN }] };
    if (sql.includes("FROM stock_locations")) return { rows: LOCATIONS };
    return { rows: [] };
  });
  const scope = await resolveBranchStockScope(client, "tenant-1", BRANCH_A);
  assert.equal(scope.scoped, true);
  assert.deepEqual([...scope.locationIds].sort(), [LOC_A, LOC_A2].sort());
  assert.equal(scope.includeNullPool, false);
  // Business-type read + branches read + locations read.
  assert.equal(seen.length, 3);
});

test("fetchBranchFefoBatches puts the branch filter in the SQL and binds the location array", async () => {
  const { client, seen } = fakeClient(() => ({
    rows: [
      { id: "batch-a", qty_on_hand: 10 },
      { id: "batch-a2", qty_on_hand: 3 },
    ],
  }));
  const scope: BranchStockScope = {
    scoped: true,
    branchId: BRANCH_A,
    locationIds: [LOC_A, LOC_A2],
    includeNullPool: false,
  };
  const batches = await fetchBranchFefoBatches(client, "product-1", scope);
  assert.deepEqual(batches, [
    { id: "batch-a", qty_on_hand: 10 },
    { id: "batch-a2", qty_on_hand: 3 },
  ]);
  assert.equal(seen.length, 1);
  const { sql, params } = seen[0];
  assert.match(sql, /location_id = ANY\(\$2\)/);
  assert.match(sql, /FOR UPDATE/);
  assert.deepEqual(params[0], "product-1");
  assert.deepEqual(params[1], [LOC_A, LOC_A2]);
  // Branch B's location id appears NOWHERE in the query — the
  // database itself cannot return a Branch B batch.
  assert.equal(sql.includes(LOC_B), false);
  assert.equal(JSON.stringify(params).includes(LOC_B), false);
});

test("fetchBranchFefoBatches for an unscoped tenant is exactly the pooled query", async () => {
  const { client, seen } = fakeClient(() => ({
    rows: [{ id: "batch-x", qty_on_hand: "5" }],
  }));
  const scope: BranchStockScope = {
    scoped: false,
    branchId: null,
    locationIds: [],
    includeNullPool: false,
  };
  const batches = await fetchBranchFefoBatches(client, "product-1", scope);
  assert.deepEqual(batches, [{ id: "batch-x", qty_on_hand: 5 }]);
  assert.equal(seen[0].sql.includes("location_id"), false);
  assert.deepEqual(seen[0].params, ["product-1"]);
});

test("branchOfLocation: NULL location is the Main Branch; a real location returns its branch; unknown returns null", async () => {
  const { client } = fakeClient((sql, params) => {
    if (sql.includes("FROM branches")) return { rows: [{ id: MAIN }] };
    if (sql.includes("FROM stock_locations")) {
      if (params[0] === LOC_B) return { rows: [{ branch_id: BRANCH_B }] };
      if (params[0] === LOC_A) return { rows: [{ branch_id: null }] };
      return { rows: [] };
    }
    return { rows: [] };
  });
  assert.equal(await branchOfLocation(client, "t1", null), MAIN);
  assert.equal(await branchOfLocation(client, "t1", LOC_B), BRANCH_B);
  // A legacy NULL-branch location is the Main Branch's store.
  assert.equal(await branchOfLocation(client, "t1", LOC_A), MAIN);
  assert.equal(await branchOfLocation(client, "t1", "no-such-location"), null);
});
