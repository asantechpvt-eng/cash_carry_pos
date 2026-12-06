// Unit tests for the bakery P1 settings + bake plan pure rules
// (lib/bakery-p1-settings.ts, lib/bakery-bake-plan.ts, 164). Run:
// npm test lib/bakery-p1.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BAKERY_DAILY_CAKE_LIMIT_DEFAULT,
  bakeryP1SettingsPatchIsEmpty,
  parseBakeryP1SettingsPatch,
  resolveBakeryP1Settings,
} from "./bakery-p1-settings.ts";
import {
  bakePlanActionRefusal,
  bakePlanApplyCount,
  canBakePlanAction,
  isValidLookbackDays,
  parseBakePlanBody,
  parseBakePlanSuggestQuery,
  suggestBakePlan,
  suggestBakeQty,
} from "./bakery-bake-plan.ts";

const RECIPE_A = "11111111-1111-4111-8111-111111111111";
const RECIPE_B = "22222222-2222-4222-8222-222222222222";
const PRODUCT_A = "33333333-3333-4333-8333-333333333333";
const PRODUCT_B = "44444444-4444-4434-8444-444444444444";

test("settings resolve to defaults on a fresh tenant (everything ON)", () => {
  const s = resolveBakeryP1Settings(null);
  assert.equal(s.bakery_bake_plan_enabled, true);
  assert.equal(s.bakery_bake_plan_lookback_days, 7);
  assert.equal(s.bakery_cake_matrix_enabled, true);
  assert.equal(s.bakery_cake_pricing_basis, "per_kg");
  assert.equal(s.bakery_daily_cake_limit, BAKERY_DAILY_CAKE_LIMIT_DEFAULT);
  assert.equal(s.bakery_delivery_enabled, true);
  assert.equal(s.bakery_labour_rate_paisa_per_hour, 0);
  assert.equal(s.bakery_overhead_percent, 0);
  assert.equal(s.bakery_leftover_enabled, true);
});

test("settings resolve: an out-of-range or garbage stored value falls back, never crashes", () => {
  const s = resolveBakeryP1Settings({
    bakery_bake_plan_lookback_days: 99,
    bakery_cake_pricing_basis: "per_dozen",
    bakery_daily_cake_limit: -3,
    bakery_overhead_percent: 250,
  });
  assert.equal(s.bakery_bake_plan_lookback_days, 7);
  assert.equal(s.bakery_cake_pricing_basis, "per_kg");
  assert.equal(s.bakery_daily_cake_limit, BAKERY_DAILY_CAKE_LIMIT_DEFAULT);
  assert.equal(s.bakery_overhead_percent, 0);
  // A stored OFF wins, and a 0 daily limit means "no limit".
  const off = resolveBakeryP1Settings({
    bakery_bake_plan_enabled: false,
    bakery_daily_cake_limit: 0,
    bakery_cake_pricing_basis: "per_serving",
  });
  assert.equal(off.bakery_bake_plan_enabled, false);
  assert.equal(off.bakery_daily_cake_limit, 0);
  assert.equal(off.bakery_cake_pricing_basis, "per_serving");
});

test("settings patch: bounds are enforced, an empty patch is empty", () => {
  assert.deepEqual(parseBakeryP1SettingsPatch({}), { patch: {} });
  assert.equal(bakeryP1SettingsPatchIsEmpty({}), true);
  const ok = parseBakeryP1SettingsPatch({
    bakery_bake_plan_lookback_days: 14,
    bakery_cake_pricing_basis: "per_serving",
    bakery_daily_cake_limit: 0,
    bakery_labour_rate_paisa_per_hour: 50000,
    bakery_overhead_percent: 10,
  });
  assert.equal("patch" in ok, true);
  if ("patch" in ok) {
    assert.equal(ok.patch.bakery_bake_plan_lookback_days, 14);
    assert.equal(ok.patch.bakery_cake_pricing_basis, "per_serving");
    assert.equal(ok.patch.bakery_daily_cake_limit, 0);
    assert.equal(ok.patch.bakery_overhead_percent, 10);
    assert.equal(bakeryP1SettingsPatchIsEmpty(ok.patch), false);
  }
  assert.match(
    (parseBakeryP1SettingsPatch({ bakery_bake_plan_lookback_days: 0 }) as { error: string }).error,
    /lookback/,
  );
  assert.match(
    (parseBakeryP1SettingsPatch({ bakery_cake_pricing_basis: "per_slice" }) as { error: string }).error,
    /per_kg|per_serving/,
  );
  assert.match(
    (parseBakeryP1SettingsPatch({ bakery_overhead_percent: 101 }) as { error: string }).error,
    /overhead/,
  );
});

test("bake plan suggestion: average daily sales minus on hand, rounded up, never below zero", () => {
  // 70 sold over 7 days = 10/day; 4 on hand → bake 6.
  assert.deepEqual(suggestBakeQty(70, 7, 4), { avgDailyQty: 10, suggestedQty: 6 });
  // 15 sold over 7 days = 2.15/day → ceil(2.15 − 0) = 3.
  assert.equal(suggestBakeQty(15, 7, 0).suggestedQty, 3);
  // On hand covers the day → bake nothing.
  assert.equal(suggestBakeQty(70, 7, 12).suggestedQty, 0);
  // A recipe that never sold suggests nothing.
  assert.equal(suggestBakeQty(0, 7, 0).suggestedQty, 0);
});

test("bake plan suggestion: a raw-material shortage is flagged, but only when something is suggested", () => {
  const [a, b] = suggestBakePlan(
    [
      {
        recipeId: RECIPE_A,
        finishedProductId: PRODUCT_A,
        soldQty: 70,
        onHandQty: 4,
        shortIngredientName: "Maida",
      },
      {
        recipeId: RECIPE_B,
        finishedProductId: PRODUCT_B,
        soldQty: 7,
        onHandQty: 10,
        shortIngredientName: "Cheeni",
      },
    ],
    7,
  );
  assert.equal(a.suggestedQty, 6);
  assert.equal(a.rawShort, true);
  assert.match(a.rawShortNote ?? "", /Maida/);
  // B suggests 0, so its shortage is not flagged — nothing to bake.
  assert.equal(b.suggestedQty, 0);
  assert.equal(b.rawShort, false);
  assert.equal(b.rawShortNote, null);
});

test("bake plan body: a valid plan parses, duplicates and bad dates refuse", () => {
  const ok = parseBakePlanBody({
    planDate: "2026-11-11",
    lines: [
      { recipeId: RECIPE_A, plannedQty: 10 },
      { recipeId: RECIPE_B, plannedQty: 0 },
    ],
  });
  assert.equal("plan" in ok, true);
  assert.match(
    (parseBakePlanBody({ planDate: "11-11-2026", lines: [{ recipeId: RECIPE_A, plannedQty: 1 }] }) as { error: string }).error,
    /YYYY-MM-DD/,
  );
  assert.match(
    (parseBakePlanBody({ planDate: "2026-11-11", lines: [] }) as { error: string }).error,
    /at least one/,
  );
  assert.match(
    (parseBakePlanBody({
      planDate: "2026-11-11",
      lines: [
        { recipeId: RECIPE_A, plannedQty: 1 },
        { recipeId: RECIPE_A, plannedQty: 2 },
      ],
    }) as { error: string }).error,
    /only once/,
  );
});

test("bake plan state machine: only a draft applies or cancels, and one tap counts only lines above zero", () => {
  assert.equal(canBakePlanAction("draft", "apply"), true);
  assert.equal(canBakePlanAction("draft", "cancel"), true);
  assert.equal(canBakePlanAction("applied", "apply"), false);
  assert.equal(canBakePlanAction("cancelled", "cancel"), false);
  assert.match(
    bakePlanActionRefusal("2026-11-11", "applied", "apply"),
    /already applied/,
  );
  assert.equal(
    bakePlanApplyCount([{ plannedQty: 10 }, { plannedQty: 0 }, { plannedQty: 5 }]),
    2,
  );
  assert.equal(parseBakePlanSuggestQuery(null).error !== undefined, true);
  assert.equal(parseBakePlanSuggestQuery("2026-11-11").planDate, "2026-11-11");
  assert.equal(isValidLookbackDays(7), true);
  assert.equal(isValidLookbackDays(0), false);
  assert.equal(isValidLookbackDays(31), false);
});
