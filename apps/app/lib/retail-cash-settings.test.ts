// Tests for lib/retail-cash-settings.ts (165, Phase 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT,
  parseRetailCashPatch,
  resolveRetailCashSettings,
  retailCashPatchIsEmpty,
} from "./retail-cash-settings.ts";

test("resolve defaults: drawer off, no idle lock, Rs 1,000 threshold, no default float", () => {
  const s = resolveRetailCashSettings(null);
  assert.equal(s.retail_cash_drawer_enabled, false);
  assert.equal(s.retail_idle_lock_minutes, 0);
  assert.equal(s.retail_count_variance_threshold_paisa, COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT);
  assert.equal(COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT, 100000);
  assert.equal(s.retail_default_float_paisa, 0);
});

test("resolve keeps stored values and clamps out-of-range ones", () => {
  const s = resolveRetailCashSettings({
    retail_cash_drawer_enabled: true,
    retail_idle_lock_minutes: 30,
    retail_count_variance_threshold_paisa: "250000",
    retail_default_float_paisa: 5000,
  });
  assert.equal(s.retail_cash_drawer_enabled, true);
  assert.equal(s.retail_idle_lock_minutes, 30);
  assert.equal(s.retail_count_variance_threshold_paisa, 250000);
  assert.equal(s.retail_default_float_paisa, 5000);
  const clamped = resolveRetailCashSettings({
    retail_idle_lock_minutes: 9999,
    retail_count_variance_threshold_paisa: -5,
  });
  assert.equal(clamped.retail_idle_lock_minutes, 0);
  assert.equal(clamped.retail_count_variance_threshold_paisa, COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT);
});

test("parse patch accepts snake and camel keys, rejects bad types", () => {
  const ok = parseRetailCashPatch({ retailCashDrawerEnabled: true, retail_idle_lock_minutes: 15 });
  assert.ok("patch" in ok);
  if ("patch" in ok) {
    assert.equal(ok.patch.retail_cash_drawer_enabled, true);
    assert.equal(ok.patch.retail_idle_lock_minutes, 15);
  }
  assert.ok("error" in parseRetailCashPatch({ retailIdleLockMinutes: 0.5 }));
  assert.ok("error" in parseRetailCashPatch({ retailIdleLockMinutes: 481 }));
  assert.ok("error" in parseRetailCashPatch({ retailCashDrawerEnabled: "yes" }));
  assert.ok("error" in parseRetailCashPatch({ retailCountVarianceThresholdPaisa: -1 }));
  assert.ok("error" in parseRetailCashPatch({ retailDefaultFloatPaisa: 1.5 }));
  assert.equal(retailCashPatchIsEmpty({}), true);
  assert.equal(retailCashPatchIsEmpty({ retail_idle_lock_minutes: 0 }), false);
});
