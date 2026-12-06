// Unit tests for the unsaved-work probe (header Logout button,
// Dec 6 2026). Run: node --test lib/unsaved-work.test.ts (from apps/app).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hasUnsavedWork,
  registerUnsavedWorkProbe,
} from "./unsaved-work.ts";

test("no probe registered: no unsaved work", () => {
  registerUnsavedWorkProbe(null);
  assert.equal(hasUnsavedWork(), false);
});

test("probe reporting work: unsaved work is true", () => {
  registerUnsavedWorkProbe(() => true);
  assert.equal(hasUnsavedWork(), true);
  registerUnsavedWorkProbe(null);
});

test("probe reporting no work: false", () => {
  registerUnsavedWorkProbe(() => false);
  assert.equal(hasUnsavedWork(), false);
  registerUnsavedWorkProbe(null);
});

test("a throwing probe reads as no work (never traps the user)", () => {
  registerUnsavedWorkProbe(() => {
    throw new Error("boom");
  });
  assert.equal(hasUnsavedWork(), false);
  registerUnsavedWorkProbe(null);
});

test("clearing the probe restores the no-work default", () => {
  registerUnsavedWorkProbe(() => true);
  registerUnsavedWorkProbe(null);
  assert.equal(hasUnsavedWork(), false);
});
