// Unit tests for the GRN wizard bottom clearance
// (lib/retail-grn-wizard-layout.ts): the Asan FAB's measured dock
// footprint against the wizard's pb-32 clearance, at the two
// viewport sizes the overlap was reported on. The staging drive
// re-proves this visually; these tests pin the numbers so a
// future FAB resize (or a clearance edit) fails loudly here
// instead of silently re-covering the wizard's bottom nav.
// Run: node --test lib/retail-grn-wizard-layout.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASAN_FAB_BOTTOM_OFFSET_PX,
  ASAN_FAB_FIGURE_HEIGHT_PX,
  ASAN_FAB_TOP_PX,
  GRN_WIZARD_BOTTOM_CLEARANCE_CLASS,
  GRN_WIZARD_BOTTOM_CLEARANCE_PX,
  GRN_WIZARD_NAV_HEIGHT_PX,
  grnWizardNavClearanceMarginPx,
  grnWizardNavClearsFab,
  grnWizardNavTopPx,
} from "./retail-grn-wizard-layout.ts";

test("GRN wizard layout: the FAB footprint is 16px offset + 76px figure = 92px", () => {
  assert.equal(ASAN_FAB_BOTTOM_OFFSET_PX, 16);
  assert.equal(ASAN_FAB_FIGURE_HEIGHT_PX, 76);
  assert.equal(ASAN_FAB_TOP_PX, 92);
});

test("GRN wizard layout: pb-32 (128px) clears the 92px FAB dock with a 36px margin", () => {
  assert.equal(GRN_WIZARD_BOTTOM_CLEARANCE_CLASS, "pb-32");
  assert.equal(GRN_WIZARD_BOTTOM_CLEARANCE_PX, 128);
  assert.ok(grnWizardNavClearsFab(GRN_WIZARD_BOTTOM_CLEARANCE_PX));
  assert.equal(
    grnWizardNavClearanceMarginPx(GRN_WIZARD_BOTTOM_CLEARANCE_PX),
    36,
  );
  // The margin must stay comfortable, not a 1px squeak: a future
  // FAB growth of a few px must not re-cover the nav.
  assert.ok(grnWizardNavClearanceMarginPx(GRN_WIZARD_BOTTOM_CLEARANCE_PX) >= 24);
});

test("GRN wizard layout: the whole 40px nav row sits above the FAB at max scroll", () => {
  // At maximum scroll the nav row's bottom edge is `clearance`
  // above the viewport bottom and its top edge is clearance +
  // height — both must be above the FAB's top edge (92px).
  const bottom = GRN_WIZARD_BOTTOM_CLEARANCE_PX;
  const top = grnWizardNavTopPx(GRN_WIZARD_BOTTOM_CLEARANCE_PX);
  assert.equal(GRN_WIZARD_NAV_HEIGHT_PX, 40);
  assert.ok(bottom > ASAN_FAB_TOP_PX);
  assert.ok(top > ASAN_FAB_TOP_PX);
  // The old shell padding (pb-5, 20px) did NOT clear it — that is
  // the overlap this fix removes.
  assert.ok(!grnWizardNavClearsFab(20));
});

test("GRN wizard layout: 1366x768 and 1280x768 clear identically (vertical-only fix)", () => {
  // Both reported viewports are 768 tall; the clearance is a
  // vertical offset, so width cannot change the result.
  for (const viewport of [
    { width: 1366, height: 768 },
    { width: 1280, height: 768 },
  ]) {
    assert.equal(viewport.height, 768);
    assert.ok(grnWizardNavClearsFab(GRN_WIZARD_BOTTOM_CLEARANCE_PX));
    assert.ok(
      grnWizardNavClearanceMarginPx(GRN_WIZARD_BOTTOM_CLEARANCE_PX) >= 24,
      `${viewport.width}x${viewport.height} must keep its margin`,
    );
  }
});
