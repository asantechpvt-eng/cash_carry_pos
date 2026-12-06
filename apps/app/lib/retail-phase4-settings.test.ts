// Unit tests for Phase 4 settings (lib/retail-phase4-settings.ts):
// all three switches default OFF (today's behaviour preserved); the
// patch parser accepts snake or camel keys and rejects non-booleans.
// Run: node --test lib/retail-phase4-settings.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailPhase4Patch,
  resolveRetailPhase4Settings,
  retailPhase4PatchIsEmpty,
} from "./retail-phase4-settings.ts";

test("phase4 settings: all three switches default OFF", () => {
  assert.deepEqual(resolveRetailPhase4Settings(null), {
    retail_branch_pricing_enabled: false,
    retail_department_tills_enabled: false,
    retail_roles_enabled: false,
  });
  assert.deepEqual(
    resolveRetailPhase4Settings({
      retail_branch_pricing_enabled: true,
      retail_department_tills_enabled: false,
      retail_roles_enabled: true,
    }),
    {
      retail_branch_pricing_enabled: true,
      retail_department_tills_enabled: false,
      retail_roles_enabled: true,
    },
  );
});

test("phase4 settings: the patch parser accepts snake or camel keys and rejects non-booleans", () => {
  const ok = parseRetailPhase4Patch({
    retailBranchPricingEnabled: true,
    retail_department_tills_enabled: false,
  });
  assert.ok(!("error" in ok));
  if (!("error" in ok)) {
    assert.equal(ok.patch.retail_branch_pricing_enabled, true);
    assert.equal(ok.patch.retail_department_tills_enabled, false);
    assert.equal(retailPhase4PatchIsEmpty(ok.patch), false);
  }
  assert.equal(retailPhase4PatchIsEmpty({}), true);
  assert.equal(
    (parseRetailPhase4Patch({ retail_roles_enabled: "yes" }) as { error: string }).error,
    "retail_roles_enabled must be a boolean",
  );
});

test("phase4 settings (168): the fail-safe fetch returns all-OFF when the settings query throws", async () => {
  // The sale / counter / role-gate hot paths must never break because
  // the settings read failed (e.g. migration 168 not applied yet in
  // the code-before-migration window, or a test fake that does not
  // answer the query). Defaults are the safe side: central prices,
  // departments as groups, no role restrictions.
  const { fetchRetailPhase4SettingsSafe } = await import(
    "./retail-phase4-settings-store.ts"
  );
  const throwingClient = {
    query: async () => {
      throw new Error("column retail_branch_pricing_enabled does not exist");
    },
  };
  assert.deepEqual(
    await fetchRetailPhase4SettingsSafe(
      throwingClient as unknown as Parameters<
        typeof fetchRetailPhase4SettingsSafe
      >[0],
    ),
    {
      retail_branch_pricing_enabled: false,
      retail_department_tills_enabled: false,
      retail_roles_enabled: false,
    },
  );
});
