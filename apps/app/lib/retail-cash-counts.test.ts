// Tests for lib/retail-cash-counts.ts (062, Wave 2 k3).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCashVariancePaisa,
  computeExpectedCashPaisa,
  isVarianceFlagged,
  parseCashCountBody,
  parseCashCountsBranchParam,
} from "./retail-cash-counts.ts";

test("expected cash = float + cash sales", () => {
  assert.equal(computeExpectedCashPaisa(50_000, 125_000), 175_000);
  assert.equal(computeExpectedCashPaisa(0, 0), 0);
});

test("variance = counted − expected, flagged when non-zero", () => {
  assert.equal(computeCashVariancePaisa(174_000, 175_000), -1000);
  assert.equal(computeCashVariancePaisa(175_000, 175_000), 0);
  assert.equal(isVarianceFlagged(-1), true);
  assert.equal(isVarianceFlagged(0), false);
  assert.equal(isVarianceFlagged(null), false);
});

test("parseCashCountBody accepts float-only and full counts", () => {
  const floatOnly = parseCashCountBody({ businessDate: "2026-10-19", floatPaisa: 50000 });
  assert.ok("input" in floatOnly);
  if ("input" in floatOnly) {
    assert.equal(floatOnly.input.counted_cash_paisa, null);
    assert.equal(floatOnly.input.counter_no, 1);
  }
  const full = parseCashCountBody({ businessDate: "2026-10-19", counterNo: 2, countedCashPaisa: 1000, note: "close" });
  assert.ok("input" in full);
  assert.ok("error" in parseCashCountBody({ businessDate: "2026-02-30" }));
  assert.ok("error" in parseCashCountBody({ businessDate: "19-10-2026", countedCashPaisa: 1 }));
  assert.ok("error" in parseCashCountBody({ businessDate: "2026-10-19", countedCashPaisa: -5 }));
  assert.ok("error" in parseCashCountBody({ businessDate: "2026-10-19", counterNo: 0 }));
});

test("parseCashCountBody carries the branch (178): absent is unscoped, bad is an error", () => {
  const branchId = "11111111-1111-4111-8111-111111111111";
  const withBranch = parseCashCountBody({ businessDate: "2026-11-24", branchId, floatPaisa: 1000 });
  assert.ok("input" in withBranch);
  if ("input" in withBranch) assert.equal(withBranch.input.branch_id, branchId);
  const snake = parseCashCountBody({ businessDate: "2026-11-24", branch_id: branchId });
  assert.ok("input" in snake);
  const unscoped = parseCashCountBody({ businessDate: "2026-11-24" });
  assert.ok("input" in unscoped);
  if ("input" in unscoped) assert.equal(unscoped.input.branch_id, null);
  assert.ok("error" in parseCashCountBody({ businessDate: "2026-11-24", branchId: "not-a-uuid" }));
});

test("parseCashCountsBranchParam (GET ?branch=): malformed is an error, valid UUID passes, absent/all is unscoped", () => {
  // Regression: the GET handler used to pass the raw param straight
  // into `WHERE id = $1`, so a malformed value made Postgres throw
  // a uuid-cast error and the route returned 500. The handler now
  // rejects it with 400 before any SQL runs, via this parser.
  assert.ok("error" in parseCashCountsBranchParam("not-a-uuid"));
  assert.ok("error" in parseCashCountsBranchParam(""));
  assert.ok("error" in parseCashCountsBranchParam("ALL"));
  assert.ok("error" in parseCashCountsBranchParam("11111111-1111-4111-8111"));
  const unknown = parseCashCountsBranchParam("99999999-9999-4999-8999-999999999999");
  assert.ok("branchId" in unknown);
  // A well-formed but unknown id passes validation here; the
  // route's branch-existence check still returns 400
  // "Unknown branch" for it, as before.
  if ("branchId" in unknown) assert.equal(unknown.branchId, "99999999-9999-4999-8999-999999999999");
  const known = parseCashCountsBranchParam("11111111-1111-4111-8111-111111111111");
  assert.ok("branchId" in known);
  if ("branchId" in known) assert.equal(known.branchId, "11111111-1111-4111-8111-111111111111");
  const absent = parseCashCountsBranchParam(null);
  assert.ok("branchId" in absent);
  if ("branchId" in absent) assert.equal(absent.branchId, null);
  const all = parseCashCountsBranchParam("all");
  assert.ok("branchId" in all);
  if ("branchId" in all) assert.equal(all.branchId, null);
});
