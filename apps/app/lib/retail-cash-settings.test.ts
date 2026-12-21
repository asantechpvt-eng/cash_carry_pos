// Tests for lib/retail-cash-settings.ts (165, Phase 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COUNT_VARIANCE_THRESHOLD_PAISA_DEFAULT,
  BLOCK_CLOSE_WITH_HELD_BILLS_DEFAULT,
  OPENING_FLOAT_FROM_LAST_CLOSE_DEFAULT,
  openingFloatLockedPaisa,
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
  // (235) Opening float from last close defaults ON.
  assert.equal(OPENING_FLOAT_FROM_LAST_CLOSE_DEFAULT, true);
  assert.equal(s.retail_opening_float_from_last_close, true);
  // A pre-migration row (NULL flag) also reads ON, never opt-in.
  assert.equal(resolveRetailCashSettings({ retail_opening_float_from_last_close: null }).retail_opening_float_from_last_close, true);
  assert.equal(resolveRetailCashSettings({ retail_opening_float_from_last_close: false }).retail_opening_float_from_last_close, false);
  // (255) Held-bill close block defaults OFF; NULL reads OFF,
  // only an explicit owner ON blocks the close.
  assert.equal(BLOCK_CLOSE_WITH_HELD_BILLS_DEFAULT, false);
  assert.equal(s.retail_block_close_with_held_bills, false);
  assert.equal(resolveRetailCashSettings({ retail_block_close_with_held_bills: null }).retail_block_close_with_held_bills, false);
  assert.equal(resolveRetailCashSettings({ retail_block_close_with_held_bills: false }).retail_block_close_with_held_bills, false);
  assert.equal(resolveRetailCashSettings({ retail_block_close_with_held_bills: true }).retail_block_close_with_held_bills, true);
});

test("(235) openingFloatLockedPaisa: locked to kept cash when ON, free when OFF or no close", () => {
  const on = { retail_opening_float_from_last_close: true };
  const off = { retail_opening_float_from_last_close: false };
  assert.equal(openingFloatLockedPaisa(on, 5570000), 5570000);
  assert.equal(openingFloatLockedPaisa(on, 0), 0);
  assert.equal(openingFloatLockedPaisa(on, null), null);
  assert.equal(openingFloatLockedPaisa(on, undefined), null);
  assert.equal(openingFloatLockedPaisa(off, 5570000), null);
});

test("(235) re-close corrects tomorrow's untouched carried float, never a manually opened session", () => {
  const route = readFileSync(
    new URL("../app/api/retail/day-close/close/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /UPDATE retail_cash_counts[\s\S]*SET float_paisa = \$5::bigint/);
  assert.match(route, /counted_cash_paisa IS NULL[\s\S]*opened_at IS NULL[\s\S]*Opening float carried from Shift Close/);
  const sessionRoute = readFileSync(
    new URL("../app/api/retail/day-close/session/route.ts", import.meta.url),
    "utf8",
  );
  // Closed gate locks to that close's kept cash, not the prior carry.
  assert.match(sessionRoute, /cashSession\.state === "closed"[\s\S]*cashSession\.next_float_paisa[\s\S]*cashSession\.suggested_float_paisa/);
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
  // (235) The last-close float switch parses as a boolean, both spellings.
  const lockOn = parseRetailCashPatch({ retailOpeningFloatFromLastClose: false });
  assert.ok("patch" in lockOn);
  if ("patch" in lockOn) assert.equal(lockOn.patch.retail_opening_float_from_last_close, false);
  assert.ok("error" in parseRetailCashPatch({ retail_opening_float_from_last_close: "yes" }));
  // (252) The held-bill close block parses as a boolean, both spellings.
  const blockOff = parseRetailCashPatch({ retailBlockCloseWithHeldBills: false });
  assert.ok("patch" in blockOff);
  if ("patch" in blockOff) assert.equal(blockOff.patch.retail_block_close_with_held_bills, false);
  const blockOn = parseRetailCashPatch({ retail_block_close_with_held_bills: true });
  assert.ok("patch" in blockOn);
  if ("patch" in blockOn) assert.equal(blockOn.patch.retail_block_close_with_held_bills, true);
  assert.ok("error" in parseRetailCashPatch({ retail_block_close_with_held_bills: "off" }));
  assert.ok("error" in parseRetailCashPatch({ retailIdleLockMinutes: 0.5 }));
  assert.ok("error" in parseRetailCashPatch({ retailIdleLockMinutes: 481 }));
  assert.ok("error" in parseRetailCashPatch({ retailCashDrawerEnabled: "yes" }));
  assert.ok("error" in parseRetailCashPatch({ retailCountVarianceThresholdPaisa: -1 }));
  assert.ok("error" in parseRetailCashPatch({ retailDefaultFloatPaisa: 1.5 }));
  assert.equal(retailCashPatchIsEmpty({}), true);
  assert.equal(retailCashPatchIsEmpty({ retail_idle_lock_minutes: 0 }), false);
});
