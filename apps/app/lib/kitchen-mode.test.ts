// Unit tests for the kitchen handling mode helpers (lib/kitchen-mode.ts,
// schema 050). Run: node --test lib/kitchen-mode.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KITCHEN_MODES,
  DEFAULT_KITCHEN_MODE,
  normalizeKitchenMode,
  validateKitchenModeInput,
  paperServeAllowedFrom,
  isPaperModeSweep,
} from "./kitchen-mode.ts";

test("the default mode is kds (the pre-050 behaviour)", () => {
  assert.equal(DEFAULT_KITCHEN_MODE, "kds");
  assert.deepEqual([...KITCHEN_MODES], ["kds", "paper"]);
});

test("normalizeKitchenMode: only the exact string 'paper' turns paper mode on", () => {
  assert.equal(normalizeKitchenMode("paper"), "paper");
  assert.equal(normalizeKitchenMode("kds"), "kds");
  assert.equal(normalizeKitchenMode(null), "kds");
  assert.equal(normalizeKitchenMode(undefined), "kds");
  assert.equal(normalizeKitchenMode(""), "kds");
  assert.equal(normalizeKitchenMode("PAPER"), "kds");
  assert.equal(normalizeKitchenMode(" paper"), "kds");
  assert.equal(normalizeKitchenMode(42), "kds");
  assert.equal(normalizeKitchenMode({}), "kds");
});

test("validateKitchenModeInput accepts exactly kds/paper and rejects the rest loudly", () => {
  assert.deepEqual(validateKitchenModeInput("kds"), { mode: "kds" });
  assert.deepEqual(validateKitchenModeInput("paper"), { mode: "paper" });
  for (const bad of ["screen", "", "PAPER", null, undefined, 1, true]) {
    const out = validateKitchenModeInput(bad);
    assert.ok("error" in out, `expected error for ${String(bad)}`);
  }
});

test("paperServeAllowedFrom: serve may start from any post-ack state, never from new/cancelled/served", () => {
  assert.equal(paperServeAllowedFrom("acknowledged"), true);
  assert.equal(paperServeAllowedFrom("preparing"), true);
  assert.equal(paperServeAllowedFrom("ready"), true);
  // "new" would mean the auto-ack never happened — a paper serve must
  // not paper over that; cancelled/served are terminal for this action.
  assert.equal(paperServeAllowedFrom("new"), false);
  assert.equal(paperServeAllowedFrom("cancelled"), false);
  assert.equal(paperServeAllowedFrom("served"), false);
});

test("isPaperModeSweep fires only on a real kds -> paper switch", () => {
  assert.equal(isPaperModeSweep("kds", "paper"), true);
  assert.equal(isPaperModeSweep(null, "paper"), true); // no settings row yet = kds
  assert.equal(isPaperModeSweep("paper", "paper"), false); // re-save is not a sweep
  assert.equal(isPaperModeSweep("paper", "kds"), false); // switching back never un-acks
  assert.equal(isPaperModeSweep("kds", "kds"), false);
});
