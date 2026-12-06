// Tests for lib/retail-wave2-settings.ts (061–064, Wave 2).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailWave2Patch,
  resolveRetailWave2Settings,
  retailWave2PatchIsEmpty,
} from "./retail-wave2-settings.ts";

test("defaults preserve pre-Wave-2 behaviour", () => {
  const s = resolveRetailWave2Settings(null);
  assert.equal(s.retail_schemes_enabled, true);
  assert.equal(s.retail_blind_close_enabled, false);
  assert.equal(s.retail_loyalty_enabled, false);
  assert.equal(s.retail_loyalty_points_per_100rs, 1);
  assert.equal(s.retail_loyalty_paisa_per_point, 100);
  assert.equal(s.retail_salesman_recovery_enabled, true);
});

test("resolve reads stored values and falls back on out-of-range ints", () => {
  const s = resolveRetailWave2Settings({
    retail_loyalty_enabled: true,
    retail_loyalty_points_per_100rs: "5",
    retail_loyalty_paisa_per_point: 99999999,
  });
  assert.equal(s.retail_loyalty_enabled, true);
  assert.equal(s.retail_loyalty_points_per_100rs, 5);
  assert.equal(s.retail_loyalty_paisa_per_point, 100); // out of range → default
});

test("parse patch accepts camelCase and snake_case, rejects bad types", () => {
  const ok = parseRetailWave2Patch({ retailLoyaltyEnabled: true, retail_loyalty_points_per_100rs: 2 });
  assert.ok("patch" in ok);
  if ("patch" in ok) {
    assert.equal(ok.patch.retail_loyalty_enabled, true);
    assert.equal(ok.patch.retail_loyalty_points_per_100rs, 2);
    assert.equal(retailWave2PatchIsEmpty(ok.patch), false);
  }
  assert.ok("error" in parseRetailWave2Patch({ retailBlindCloseEnabled: "yes" }));
  assert.ok("error" in parseRetailWave2Patch({ retailLoyaltyPaisaPerPoint: -1 }));
  const empty = parseRetailWave2Patch({});
  assert.ok("patch" in empty && retailWave2PatchIsEmpty(empty.patch));
});
