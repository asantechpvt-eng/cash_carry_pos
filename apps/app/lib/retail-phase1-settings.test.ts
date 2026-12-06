// Phase 1 settings (167) — resolve defaults + patch parsing.
// Run: npm test (apps/app/package.json).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRetailPhase1Patch,
  resolveRetailPhase1Settings,
  retailPhase1PatchIsEmpty,
  PHASE1_DEFAULTS,
} from "./retail-phase1-settings.ts";

test("resolve: null row gives the documented defaults", () => {
  assert.deepEqual(resolveRetailPhase1Settings(null), PHASE1_DEFAULTS);
  assert.equal(PHASE1_DEFAULTS.retail_po_approval_required, true);
  assert.equal(PHASE1_DEFAULTS.retail_markdown_enabled, false);
  assert.equal(PHASE1_DEFAULTS.retail_markdown_percent, 20);
  assert.equal(PHASE1_DEFAULTS.retail_markdown_hours_before_expiry, 24);
});

test("resolve: out-of-range values fall back, booleans coerce safely", () => {
  const resolved = resolveRetailPhase1Settings({
    retail_markdown_percent: 150,
    retail_reorder_lead_days: -3,
    retail_markdown_enabled: true,
    retail_po_approval_required: false,
  });
  assert.equal(resolved.retail_markdown_percent, 20);
  assert.equal(resolved.retail_reorder_lead_days, 7);
  assert.equal(resolved.retail_markdown_enabled, true);
  assert.equal(resolved.retail_po_approval_required, false);
});

test("parse patch: accepts snake_case + camelCase, refuses bad values", () => {
  const ok = parseRetailPhase1Patch({
    poApprovalRequired: false,
    markdownPercent: 30,
    retail_markdown_hours_before_expiry: 48,
  });
  assert.ok(!("error" in ok));
  assert.deepEqual(ok.patch, {
    retail_po_approval_required: false,
    retail_markdown_percent: 30,
    retail_markdown_hours_before_expiry: 48,
  });
  assert.equal(
    (parseRetailPhase1Patch({ markdownPercent: 101 }) as { error: string }).error,
    "retail_markdown_percent must be a whole number between 0 and 100",
  );
  assert.equal(
    (parseRetailPhase1Patch({ reorderEnabled: "yes" }) as { error: string }).error,
    "retail_reorder_enabled must be true or false",
  );
  assert.equal(retailPhase1PatchIsEmpty({}), true);
  assert.equal(retailPhase1PatchIsEmpty({ retail_reorder_enabled: false }), false);
});
