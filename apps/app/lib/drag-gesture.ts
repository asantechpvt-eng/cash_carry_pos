// Till drag-to-bill gesture rules — pure logic, unit-tested in
// drag-gesture.test.ts. Three gestures all begin as a press on a
// menu tile, and the till must never confuse them:
//   tap    → the click path (opens the item dialog — unchanged)
//   scroll → a touch fling that starts on a tile scrolls the grid
//   drag   → a ghost follows the pointer; releasing over the order
//            panel adds the item — or opens the dialog when the
//            item carries choices (variants/addons are never
//            guessed at).
// A mouse drag activates on movement alone. Touch/pen must be
// press-and-HELD first: a finger that starts moving immediately is
// scrolling, and a finger still down after the hold is dragging —
// only then does the caller suppress scrolling for that gesture.

/** Mouse: movement (px) from the press point that starts a drag. */
export const MOUSE_DRAG_THRESHOLD_PX = 6;
/** Touch/pen: press-and-hold time (ms) before a drag may start. */
export const TOUCH_HOLD_MS = 200;
/** Touch/pen: movement (px) tolerated during the hold. Past this
 *  before the hold elapses, the gesture is a scroll — abort. */
export const TOUCH_SLOP_PX = 10;

export type DragDecision = "activate" | "abort" | "wait";

/**
 * Decide what a still-pressed pointer means. Called on every
 * pointermove during a press, and once by the hold timer (with the
 * latest offsets) for touch/pen.
 */
export function dragDecision(
  pointerType: string,
  sample: { dx: number; dy: number; elapsedMs: number },
): DragDecision {
  const dist = Math.hypot(sample.dx, sample.dy);
  if (pointerType === "mouse") {
    return dist >= MOUSE_DRAG_THRESHOLD_PX ? "activate" : "wait";
  }
  // touch / pen — and any unknown pointer type — must be held first.
  if (sample.elapsedMs >= TOUCH_HOLD_MS) return "activate";
  if (dist > TOUCH_SLOP_PX) return "abort"; // moved early = a scroll
  return "wait";
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Inclusive hit test — the order panel's bounding rect at drop time. */
export function pointInRect(x: number, y: number, rect: RectLike): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

/**
 * An item needs the config dialog when it carries choices — the
 * exact test the tile's "options" chip uses. Plain items are the
 * only ones a drop may add directly; anything with variants or
 * add-on groups opens the dialog instead.
 */
export function itemNeedsDialog(item: {
  variants: readonly unknown[];
  addon_group_ids: readonly unknown[];
}): boolean {
  return item.variants.length > 0 || item.addon_group_ids.length > 0;
}
