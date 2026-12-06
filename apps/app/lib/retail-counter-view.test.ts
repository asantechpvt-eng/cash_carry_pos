// Unit tests for the retail counter view preference
// (lib/retail-counter-view.ts): the stored Cards/Classic choice is
// parsed defensively — only the exact "classic" string opts into
// Classic; everything else keeps the default card grid. (Dec 1,
// design train: the List view is removed — a stored "list" falls
// back to "cards".)
// Run: node --test lib/retail-counter-view.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RETAIL_COUNTER_VIEW_KEY,
  parseRetailCounterView,
} from "./retail-counter-view.ts";

test("view preference: the stored values round-trip", () => {
  assert.equal(parseRetailCounterView("classic"), "classic");
  assert.equal(parseRetailCounterView("cards"), "cards");
});

test("view preference: the removed list view falls back to cards", () => {
  assert.equal(parseRetailCounterView("list"), "cards");
});

test("view preference: missing or corrupt values default to cards", () => {
  assert.equal(parseRetailCounterView(null), "cards");
  assert.equal(parseRetailCounterView(undefined), "cards");
  assert.equal(parseRetailCounterView(""), "cards");
  assert.equal(parseRetailCounterView("LIST"), "cards");
  assert.equal(parseRetailCounterView("CLASSIC"), "cards");
  assert.equal(parseRetailCounterView("grid"), "cards");
  assert.equal(parseRetailCounterView(42), "cards");
  assert.equal(parseRetailCounterView({ view: "list" }), "cards");
});

test("view preference: the storage key is the versioned counter key", () => {
  assert.equal(RETAIL_COUNTER_VIEW_KEY, "asantech.retail.counter-view.v1");
});
