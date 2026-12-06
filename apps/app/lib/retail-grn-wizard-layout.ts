// GRN wizard bottom clearance (Train C, Nov 2026) — the layout
// proof for the Asan FAB covering the wizard's bottom navigation
// at 1366x768 (and 1280x768).
//
// GEOMETRY (measured from the shell, not guessed):
//   * /retail/stock/receive is a full-width retail route
//     (lib/retail-shell-nav.ts — the sidebar is hidden on entry),
//     so the wizard content starts at the viewport's left edge
//     (shell content px-4/lg:px-5) and its bottom nav row —
//     Previous / Next / Confirm & Receive, left-aligned — sits
//     directly under the Asan FAB dock.
//   * The FAB is AvatarCompanion via AgentWidget (dropTillDesktop
//     is always true): fixed, bottom-LEFT, left-4, figure
//     h-[54px] sm:h-[76px]. At desktop widths the dock's top edge
//     is bottom-offset (16px, bottom-4) + figure (76px) = 92px
//     above the viewport bottom. (The same liftCls also carries
//     bottom-0, which would put the top at 76px instead — the
//     clearance below covers BOTH readings, so the fix does not
//     depend on which class wins the built-CSS cascade.)
//   * The shell gives the page only pb-5 (20px), so at maximum
//     scroll the nav row's bottom edge rested ~20px above the
//     viewport bottom — underneath the 92px-tall FAB footprint.
//     The FAB is z-30 and fixed, so the row's left buttons were
//     unreachable, not just visually covered.
//
// FIX: the wizard root carries pb-32 (128px) of bottom padding,
// so at maximum scroll the nav row's bottom edge sits 128px
// above the viewport bottom — 36px clear of the FAB's top edge
// — and the whole 40px-tall row is clickable. The fix is
// vertical only, so 1366x768 and 1280x768 (same 768 height)
// clear identically; widening the window cannot re-cover it.
// The staging drive re-proves it visually; this file pins the
// numbers so a future FAB resize breaks the test instead of
// silently re-covering the wizard.

/** FAB bottom offset from the viewport bottom (Tailwind bottom-4). */
export const ASAN_FAB_BOTTOM_OFFSET_PX = 16;

/** FAB avatar figure height at desktop widths (sm:h-[76px]). */
export const ASAN_FAB_FIGURE_HEIGHT_PX = 76;

/** Height of the FAB dock above the viewport bottom: the
 *  footprint that can cover in-flow content (worst case). */
export const ASAN_FAB_TOP_PX =
  ASAN_FAB_BOTTOM_OFFSET_PX + ASAN_FAB_FIGURE_HEIGHT_PX; // 92

/** Bottom clearance the GRN wizard root carries (Tailwind pb-32). */
export const GRN_WIZARD_BOTTOM_CLEARANCE_PX = 128;

/** The Tailwind class that realizes the clearance above. */
export const GRN_WIZARD_BOTTOM_CLEARANCE_CLASS = "pb-32";

/** Height of the wizard's bottom nav row (button min-height). */
export const GRN_WIZARD_NAV_HEIGHT_PX = 40;

/**
 * True when the nav row's BOTTOM edge, at maximum scroll, sits
 * above the FAB's top edge — i.e. no part of the row is under
 * the dock. The row's top edge is clearance + height above the
 * viewport bottom, so the bottom edge alone decides it.
 */
export function grnWizardNavClearsFab(clearancePx: number): boolean {
  return clearancePx > ASAN_FAB_TOP_PX;
}

/** Gap, in px, between the FAB's top edge and the nav row's
 *  bottom edge at maximum scroll (must stay comfortably > 0). */
export function grnWizardNavClearanceMarginPx(clearancePx: number): number {
  return clearancePx - ASAN_FAB_TOP_PX;
}

/**
 * The nav row's TOP edge above the viewport bottom at maximum
 * scroll — the whole row (top to bottom) must clear the FAB.
 */
export function grnWizardNavTopPx(
  clearancePx: number,
  navHeightPx: number = GRN_WIZARD_NAV_HEIGHT_PX,
): number {
  return clearancePx + navHeightPx;
}
