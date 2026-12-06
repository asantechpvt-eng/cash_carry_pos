// Unit tests for the counter rate toggle preference
// (lib/retail-counter-rate.ts): the stored Retail/Wholesale
// choice is parsed defensively — only the exact "wholesale"
// string selects wholesale; everything else (missing key, the
// legacy "auto" from before Nov 30, a corrupt / hand-edited
// value) defaults to Retail, the toggle's default.
// Run: node --test lib/retail-counter-rate.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RETAIL_COUNTER_RATE_KEY,
  parseRetailCounterRate,
} from "./retail-counter-rate.ts";

test("rate preference: the stored values round-trip", () => {
  assert.equal(parseRetailCounterRate("retail"), "retail");
  assert.equal(parseRetailCounterRate("wholesale"), "wholesale");
});

test("rate preference: the legacy auto and corrupt values default to retail", () => {
  // (Nov 30: Auto removed from the toggle by owner order.) A
  // device that stored "auto" before the removal lands on the
  // new default, Retail.
  assert.equal(parseRetailCounterRate("auto"), "retail");
  assert.equal(parseRetailCounterRate(null), "retail");
  assert.equal(parseRetailCounterRate(undefined), "retail");
  assert.equal(parseRetailCounterRate(""), "retail");
  assert.equal(parseRetailCounterRate("RETAIL"), "retail");
  assert.equal(parseRetailCounterRate("wholesale-rate"), "retail");
  assert.equal(parseRetailCounterRate(42), "retail");
  assert.equal(parseRetailCounterRate({ rate: "retail" }), "retail");
});

test("rate preference: the storage key is the versioned counter key", () => {
  assert.equal(RETAIL_COUNTER_RATE_KEY, "asantech.retail.counter-rate.v1");
});
