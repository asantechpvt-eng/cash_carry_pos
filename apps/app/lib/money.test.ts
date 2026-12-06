// Money formatting pins — formatPaisaDigits is the bare-digit
// figure the F6 cost / F8 profit rail readouts use (Dec 2
// ~22:29, owner: remove "Cost" and "Rs" — just the digit).
// Run: node --test lib/money.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { formatPaisa, formatPaisaDigits } from "./money.ts";

test("formatPaisaDigits: bare digits, no Rs, no spaces", () => {
  assert.equal(formatPaisaDigits(4700), "47");
  assert.equal(formatPaisaDigits(7500), "75");
  assert.equal(formatPaisaDigits(0), "0");
  assert.equal(formatPaisaDigits(-7500), "-75");
  assert.equal(formatPaisaDigits(125000), "1,250");
  assert.equal(formatPaisaDigits(4750), "47.50");
  assert.equal(formatPaisaDigits(-4750), "-47.50");
  // The labelled form is untouched.
  assert.equal(formatPaisa(4700), "Rs 47");
  assert.equal(formatPaisa(-7500), "-Rs 75");
});
