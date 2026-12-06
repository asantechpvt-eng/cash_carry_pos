// Unit tests for the bakery production pure rules
// (lib/bakery-production.ts, 149, Phase B/D4, spec §4.3). Run:
// npm test lib/bakery-production.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canProductionAction,
  isOverYield,
  parseCompleteBody,
  parseProductionBody,
  parseProductionPatchBody,
  productionActionRefusal,
  productionExpiryDate,
  productionUnitCostPaisa,
  rawShortError,
  totalProducedQty,
} from "./bakery-production.ts";

test("the status machine: draft starts/cancels, in_progress completes/cancels, completed is terminal", () => {
  assert.equal(canProductionAction("draft", "start"), true);
  assert.equal(canProductionAction("draft", "cancel"), true);
  assert.equal(canProductionAction("draft", "complete"), false);
  assert.equal(canProductionAction("in_progress", "complete"), true);
  assert.equal(canProductionAction("in_progress", "cancel"), true);
  assert.equal(canProductionAction("in_progress", "start"), false);
  assert.equal(canProductionAction("completed", "start"), false);
  assert.equal(canProductionAction("completed", "complete"), false);
  assert.equal(canProductionAction("completed", "cancel"), false);
  assert.equal(canProductionAction("cancelled", "start"), false);
});

test("a completed order refuses every action with the never-edit message", () => {
  const refusal = productionActionRefusal("PRD-3", "completed", "cancel");
  assert.match(refusal, /already completed and can never be changed/);
  assert.match(refusal, /new adjustment/);
});

test("RAW_SHORT names the ingredient with available vs required", () => {
  const err = rawShortError({
    ingredientName: "Maida",
    availableQty: 5,
    requiredQty: 16,
    unit: "kg",
  });
  assert.equal(err.status, 400);
  assert.equal(err.code, "RAW_SHORT");
  assert.match(err.error, /Maida/);
  assert.match(err.error, /available 5 kg/);
  assert.match(err.error, /required 16 kg/);
  assert.doesNotMatch(err.error, /RAW_SHORT/);
});

test("finished goods expire production date + shelf life, null stays null", () => {
  assert.equal(
    productionExpiryDate(new Date("2026-11-09T06:00:00Z"), 3),
    "2026-11-12",
  );
  assert.equal(productionExpiryDate(new Date("2026-11-09T06:00:00Z"), 7), "2026-11-16");
  assert.equal(productionExpiryDate(new Date("2026-11-09T06:00:00Z"), null), null);
});

test("unit cost is total raw cost per sellable unit, rounded to the paisa", () => {
  assert.equal(productionUnitCostPaisa(188000, 20), 9400);
  assert.equal(productionUnitCostPaisa(100, 3), 33);
  assert.equal(productionUnitCostPaisa(100, 0), null);
});

test("over-yield is actual above planned; total baked adds wastage", () => {
  assert.equal(isOverYield(22, 20), true);
  assert.equal(isOverYield(20, 20), false);
  assert.equal(isOverYield(18, 20), false);
  assert.equal(totalProducedQty(20, 2), 22);
  assert.equal(totalProducedQty(20, 0), 20);
});

test("parseProductionBody requires a recipe and a positive planned quantity", () => {
  assert.ok("error" in parseProductionBody({ plannedQty: 20 }));
  assert.ok("error" in parseProductionBody({ recipeId: "r", plannedQty: 0 }));
  const ok = parseProductionBody({ recipeId: "r", plannedQty: 20, plannedDate: "2026-11-10" });
  assert.ok(!("error" in ok));
  assert.ok("error" in parseProductionBody({ recipeId: "r", plannedQty: 20, plannedDate: "10/11/2026" }));
});

test("parseCompleteBody requires actual yield and a reason whenever wastage is recorded", () => {
  assert.ok("error" in parseCompleteBody({}));
  assert.ok("error" in parseCompleteBody({ actualYieldQty: 20, wastageQty: 2 }));
  const ok = parseCompleteBody({
    actualYieldQty: 20,
    wastageQty: 2,
    wastageReason: "Two loaves burnt",
  });
  assert.ok(!("error" in ok));
  if ("error" in ok) return;
  assert.equal(ok.complete.wastageQty, 2);
  assert.equal(ok.complete.wastageReason, "Two loaves burnt");
});

test("parseProductionBody accepts a department id, null, or absent (169)", () => {
  const DEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const base = { recipeId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", plannedQty: 20 };
  const withDept = parseProductionBody({ ...base, departmentId: DEPT });
  assert.ok(!("error" in withDept));
  if (!("error" in withDept)) assert.equal(withDept.order.departmentId, DEPT);
  const noDept = parseProductionBody({ ...base, departmentId: null });
  assert.ok(!("error" in noDept));
  if (!("error" in noDept)) assert.equal(noDept.order.departmentId, null);
  const absent = parseProductionBody(base);
  assert.ok(!("error" in absent));
  if (!("error" in absent)) assert.equal(absent.order.departmentId, undefined);
  assert.ok("error" in parseProductionBody({ ...base, departmentId: "not-a-uuid" }));
});

test("parseProductionPatchBody accepts a department move or clear (169)", () => {
  const DEPT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const moved = parseProductionPatchBody({ departmentId: DEPT });
  assert.ok(!("error" in moved));
  if (!("error" in moved)) assert.equal(moved.patch.departmentId, DEPT);
  const cleared = parseProductionPatchBody({ departmentId: null });
  assert.ok(!("error" in cleared));
  if (!("error" in cleared)) assert.equal(cleared.patch.departmentId, null);
  assert.ok("error" in parseProductionPatchBody({ departmentId: "not-a-uuid" }));
});
