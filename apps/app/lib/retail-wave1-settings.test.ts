// Unit tests for Wave 1 settings helpers (lib/retail-wave1-settings.ts).
// Run: node --test lib/retail-wave1-settings.test.ts   (from apps/app)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailWave1Patch,
  resolveRetailWave1Settings,
  retailWave1PatchIsEmpty,
} from "./retail-wave1-settings.ts";

test("defaults preserve pre-Wave-1 behaviour", () => {
  assert.deepEqual(resolveRetailWave1Settings(null), {
    retail_tier_pricing_enabled: true,
    retail_blind_counts_enabled: false,
    retail_dead_stock_days: 90,
    retail_forecast_lead_days: 7,
    retail_low_stock_threshold: 5,
    retail_negative_stock_mode: "block",
  });
  assert.deepEqual(resolveRetailWave1Settings({}), resolveRetailWave1Settings(null));
});

test("stored values resolve; pg numeric strings parse; junk falls back", () => {
  const s = resolveRetailWave1Settings({
    retail_tier_pricing_enabled: false,
    retail_blind_counts_enabled: true,
    retail_dead_stock_days: "45",
    retail_forecast_lead_days: 14,
    retail_low_stock_threshold: "12",
  });
  assert.deepEqual(s, {
    retail_tier_pricing_enabled: false,
    retail_blind_counts_enabled: true,
    retail_dead_stock_days: 45,
    retail_forecast_lead_days: 14,
    retail_low_stock_threshold: 12,
    retail_negative_stock_mode: "block",
  });
  assert.equal(resolveRetailWave1Settings({ retail_dead_stock_days: -3 }).retail_dead_stock_days, 90);
  assert.equal(resolveRetailWave1Settings({ retail_forecast_lead_days: 9999 }).retail_forecast_lead_days, 7);
});

test("low-stock threshold defaults to 5 and out-of-range values fall back", () => {
  assert.equal(resolveRetailWave1Settings(null).retail_low_stock_threshold, 5);
  assert.equal(resolveRetailWave1Settings({}).retail_low_stock_threshold, 5);
  assert.equal(resolveRetailWave1Settings({ retail_low_stock_threshold: 0 }).retail_low_stock_threshold, 0);
  assert.equal(resolveRetailWave1Settings({ retail_low_stock_threshold: -1 }).retail_low_stock_threshold, 5);
  assert.equal(resolveRetailWave1Settings({ retail_low_stock_threshold: 100001 }).retail_low_stock_threshold, 5);
  assert.equal(resolveRetailWave1Settings({ retail_low_stock_threshold: 2.5 }).retail_low_stock_threshold, 5);
});

test("patch accepts snake_case and camelCase, validates ranges", () => {
  assert.deepEqual(parseRetailWave1Patch({ retailTierPricingEnabled: false, retail_dead_stock_days: 30 }), {
    patch: { retail_tier_pricing_enabled: false, retail_dead_stock_days: 30 },
  });
  assert.ok("error" in parseRetailWave1Patch({ retail_dead_stock_days: 0 }));
  assert.ok("error" in parseRetailWave1Patch({ retail_forecast_lead_days: 1.5 }));
  assert.ok("error" in parseRetailWave1Patch({ retail_blind_counts_enabled: "yes" }));
  assert.equal(retailWave1PatchIsEmpty({}), true);
  assert.equal(retailWave1PatchIsEmpty({ retail_blind_counts_enabled: true }), false);
});

test("patch accepts the low-stock threshold in both spellings and validates it", () => {
  assert.deepEqual(parseRetailWave1Patch({ retailLowStockThreshold: 10 }), {
    patch: { retail_low_stock_threshold: 10 },
  });
  assert.deepEqual(parseRetailWave1Patch({ retail_low_stock_threshold: 0 }), {
    patch: { retail_low_stock_threshold: 0 },
  });
  assert.ok("error" in parseRetailWave1Patch({ retail_low_stock_threshold: -1 }));
  assert.ok("error" in parseRetailWave1Patch({ retail_low_stock_threshold: 100001 }));
  assert.ok("error" in parseRetailWave1Patch({ retail_low_stock_threshold: 2.5 }));
  assert.ok("error" in parseRetailWave1Patch({ retailLowStockThreshold: "10" }));
});

// (Dec 8 2026, sell without stock) The Operations card's toggle
// writes allow/block onto the negative-stock mode the Counter
// Behaviour card owns as a 3-way choice — same column, same
// validation; an untouched "warn" resolves through unchanged.
test("negative stock mode: allow/warn resolve, junk falls back to block", () => {
  assert.equal(resolveRetailWave1Settings({ retail_negative_stock_mode: "allow" }).retail_negative_stock_mode, "allow");
  assert.equal(resolveRetailWave1Settings({ retail_negative_stock_mode: "warn" }).retail_negative_stock_mode, "warn");
  assert.equal(resolveRetailWave1Settings({ retail_negative_stock_mode: "yes" }).retail_negative_stock_mode, "block");
  assert.equal(resolveRetailWave1Settings({ retail_negative_stock_mode: null }).retail_negative_stock_mode, "block");
});

test("negative stock mode patch accepts both spellings and validates", () => {
  assert.deepEqual(parseRetailWave1Patch({ retailNegativeStockMode: "allow" }), {
    patch: { retail_negative_stock_mode: "allow" },
  });
  assert.deepEqual(parseRetailWave1Patch({ retail_negative_stock_mode: "warn" }), {
    patch: { retail_negative_stock_mode: "warn" },
  });
  assert.deepEqual(parseRetailWave1Patch({ retail_negative_stock_mode: "block" }), {
    patch: { retail_negative_stock_mode: "block" },
  });
  assert.ok("error" in parseRetailWave1Patch({ retailNegativeStockMode: "yes" }));
  assert.ok("error" in parseRetailWave1Patch({ retail_negative_stock_mode: true }));
  assert.equal(retailWave1PatchIsEmpty({ retail_negative_stock_mode: "allow" }), false);
});
