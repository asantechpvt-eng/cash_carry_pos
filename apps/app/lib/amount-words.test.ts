// Amount-in-words tests — run: node --test lib/amount-words.test.ts
// (from apps/app). The cases the Invoice Studio brief pins down —
// 0, 100, 101, 100000 paisa — plus the lakh/crore-scale values, which
// in the app's international (en-PK) grouping are HUNDRED THOUSAND /
// TEN MILLION. Every expectation is spelled out in full so a wording
// change can never slip through as a "close enough" diff.
import { test } from "node:test";
import assert from "node:assert/strict";
import { amountInWords, numberInWords } from "./amount-words.ts";

test("zero and paisa-only amounts", () => {
  assert.equal(amountInWords(0), "RUPEES ZERO ONLY");
  assert.equal(amountInWords(1), "ONE PAISA ONLY");
  assert.equal(amountInWords(50), "FIFTY PAISA ONLY");
  assert.equal(amountInWords(99), "NINETY NINE PAISA ONLY");
});

test("rupee boundaries: 100 and 101 paisa", () => {
  assert.equal(amountInWords(100), "RUPEES ONE ONLY");
  assert.equal(amountInWords(101), "RUPEES ONE AND ONE PAISA ONLY");
  assert.equal(amountInWords(110), "RUPEES ONE AND TEN PAISA ONLY");
});

test("the till's everyday totals", () => {
  assert.equal(amountInWords(38000), "RUPEES THREE HUNDRED EIGHTY ONLY");
  assert.equal(
    amountInWords(182520),
    "RUPEES ONE THOUSAND EIGHT HUNDRED TWENTY FIVE AND TWENTY PAISA ONLY",
  );
  assert.equal(amountInWords(100000), "RUPEES ONE THOUSAND ONLY");
});

test("lakh / crore scale in the international system", () => {
  // Rs 100,000 (one lakh) — international grouping: ONE HUNDRED THOUSAND.
  assert.equal(amountInWords(10_000_000), "RUPEES ONE HUNDRED THOUSAND ONLY");
  // Rs 10,000,000 (one crore) — international: TEN MILLION.
  assert.equal(amountInWords(1_000_000_000), "RUPEES TEN MILLION ONLY");
  assert.equal(
    amountInWords(123_456_789),
    "RUPEES ONE MILLION TWO HUNDRED THIRTY FOUR THOUSAND FIVE HUNDRED SIXTY SEVEN AND EIGHTY NINE PAISA ONLY",
  );
});

test("number words composition", () => {
  assert.equal(numberInWords(0), "ZERO");
  assert.equal(numberInWords(7), "SEVEN");
  assert.equal(numberInWords(15), "FIFTEEN");
  assert.equal(numberInWords(40), "FORTY");
  assert.equal(numberInWords(99), "NINETY NINE");
  assert.equal(numberInWords(100), "ONE HUNDRED");
  assert.equal(numberInWords(115), "ONE HUNDRED FIFTEEN");
  assert.equal(numberInWords(2000), "TWO THOUSAND");
  assert.equal(numberInWords(1_000_000), "ONE MILLION");
  assert.equal(numberInWords(2_500_000_000), "TWO BILLION FIVE HUNDRED MILLION");
});

test("negatives and invalid input", () => {
  assert.equal(amountInWords(-100), "MINUS RUPEES ONE ONLY");
  assert.throws(() => amountInWords(10.5));
  assert.throws(() => numberInWords(-1));
});
