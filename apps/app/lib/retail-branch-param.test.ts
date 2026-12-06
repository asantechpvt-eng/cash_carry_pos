// Tests for parseRetailBranchParam (lib/retail-stock.ts, DoE
// combined): the shared `?branch=<id|all>` parser every retail GET
// uses. A malformed value must fail HERE, before any SQL runs —
// without it the value reaches a query that casts it to uuid and
// Postgres throws, surfacing as a 500 (the cash-counts GET was the
// first instance; the other twelve GETs shared the same hole).
// Run: node --test lib/retail-branch-param.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRetailBranchParam } from "./retail-stock.ts";

const BRANCH = "11111111-1111-4111-8111-111111111111";

test("parseRetailBranchParam: absent and 'all' mean unscoped", () => {
  assert.deepEqual(parseRetailBranchParam(null), { branchId: null });
  assert.deepEqual(parseRetailBranchParam("all"), { branchId: null });
});

test("parseRetailBranchParam: a well-formed UUID passes through", () => {
  assert.deepEqual(parseRetailBranchParam(BRANCH), { branchId: BRANCH });
  // UUIDs are case-insensitive.
  assert.deepEqual(parseRetailBranchParam(BRANCH.toUpperCase()), {
    branchId: BRANCH.toUpperCase(),
  });
});

test("parseRetailBranchParam: a malformed value is a clean error, not a 500", () => {
  for (const bad of ["xyz", "123", "", "all ", " all", `${BRANCH}x`, "11111111-1111-4111-8111"]) {
    assert.deepEqual(parseRetailBranchParam(bad), {
      error: "branch must be a valid id",
    });
  }
});
