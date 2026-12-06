// Drag-gesture discrimination tests — run: node --test lib/drag-gesture.test.ts
// (from apps/app). What is under test is the pure decision layer of
// the till's drag-to-bill: given a pointer type and a movement/time
// sample from a press on a tile, does the gesture become a drag,
// die as a scroll, or keep waiting? The DOM wiring (pointer events,
// ghost, drop) is exercised on staging (see the Batch-2 finisher
// checklist); the rules that keep taps opening the dialog and flings
// scrolling — the regressions that must never ship — live here.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MOUSE_DRAG_THRESHOLD_PX,
  TOUCH_HOLD_MS,
  TOUCH_SLOP_PX,
  dragDecision,
  itemNeedsDialog,
  pointInRect,
} from "./drag-gesture.ts";

test("mouse: below the threshold keeps waiting (it is still a tap)", () => {
  assert.equal(dragDecision("mouse", { dx: 0, dy: 0, elapsedMs: 0 }), "wait");
  assert.equal(
    dragDecision("mouse", { dx: MOUSE_DRAG_THRESHOLD_PX - 1, dy: 0, elapsedMs: 40 }),
    "wait",
  );
  // Diagonal just under the threshold (4,4) ≈ 5.66px.
  assert.equal(dragDecision("mouse", { dx: 4, dy: 4, elapsedMs: 40 }), "wait");
});

test("mouse: at/past the threshold activates, however long it took", () => {
  assert.equal(
    dragDecision("mouse", { dx: MOUSE_DRAG_THRESHOLD_PX, dy: 0, elapsedMs: 30 }),
    "activate",
  );
  assert.equal(dragDecision("mouse", { dx: 5, dy: 5, elapsedMs: 900 }), "activate");
  assert.equal(dragDecision("mouse", { dx: -30, dy: 0, elapsedMs: 30 }), "activate");
});

test("touch: a quick tap never activates, however still the finger", () => {
  assert.equal(dragDecision("touch", { dx: 0, dy: 0, elapsedMs: 0 }), "wait");
  assert.equal(
    dragDecision("touch", { dx: 2, dy: 1, elapsedMs: TOUCH_HOLD_MS - 1 }),
    "wait",
  );
});

test("touch: press-and-hold activates (the hold timer's call)", () => {
  assert.equal(dragDecision("touch", { dx: 0, dy: 0, elapsedMs: TOUCH_HOLD_MS }), "activate");
  assert.equal(dragDecision("touch", { dx: 3, dy: 3, elapsedMs: TOUCH_HOLD_MS + 80 }), "activate");
});

test("touch: moving past the slop before the hold elapses is a scroll — abort", () => {
  assert.equal(
    dragDecision("touch", { dx: TOUCH_SLOP_PX + 1, dy: 0, elapsedMs: 60 }),
    "abort",
  );
  assert.equal(dragDecision("touch", { dx: 0, dy: -40, elapsedMs: 120 }), "abort");
  // Exactly at the slop is still within tolerance — keep waiting.
  assert.equal(
    dragDecision("touch", { dx: TOUCH_SLOP_PX, dy: 0, elapsedMs: 120 }),
    "wait",
  );
});

test("touch: a slow deliberate move that crosses the hold time activates", () => {
  assert.equal(dragDecision("touch", { dx: 40, dy: 0, elapsedMs: TOUCH_HOLD_MS }), "activate");
  assert.equal(dragDecision("touch", { dx: 40, dy: 0, elapsedMs: TOUCH_HOLD_MS + 300 }), "activate");
});

test("pen follows the touch rules, not the mouse rules", () => {
  assert.equal(dragDecision("pen", { dx: 20, dy: 0, elapsedMs: 50 }), "abort");
  assert.equal(dragDecision("pen", { dx: 0, dy: 0, elapsedMs: TOUCH_HOLD_MS }), "activate");
});

test("unknown pointer types get the safe (touch) rules", () => {
  assert.equal(dragDecision("", { dx: 30, dy: 0, elapsedMs: 10 }), "abort");
  assert.equal(dragDecision("", { dx: 0, dy: 0, elapsedMs: TOUCH_HOLD_MS }), "activate");
});

test("pointInRect: inside, edges inclusive, outside", () => {
  const r = { left: 100, top: 50, right: 300, bottom: 400 };
  assert.equal(pointInRect(200, 200, r), true);
  assert.equal(pointInRect(100, 50, r), true); // top-left corner
  assert.equal(pointInRect(300, 400, r), true); // bottom-right corner
  assert.equal(pointInRect(99, 200, r), false);
  assert.equal(pointInRect(301, 200, r), false);
  assert.equal(pointInRect(200, 49, r), false);
  assert.equal(pointInRect(200, 401, r), false);
});

test("itemNeedsDialog: only plain items may be added by a drop", () => {
  assert.equal(itemNeedsDialog({ variants: [], addon_group_ids: [] }), false);
  assert.equal(itemNeedsDialog({ variants: [{ id: "v1" }], addon_group_ids: [] }), true);
  assert.equal(itemNeedsDialog({ variants: [], addon_group_ids: ["g1"] }), true);
  assert.equal(itemNeedsDialog({ variants: [{ id: "v1" }], addon_group_ids: ["g1"] }), true);
});
