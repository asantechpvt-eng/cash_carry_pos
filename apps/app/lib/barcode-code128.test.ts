// Unit tests for the Code 128-B encoder/decoder
// (lib/barcode-code128.ts, 164, Phase 3 People/Shop).
// Run: npm test lib/barcode-code128.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CODE128_START_B,
  CODE128_STOP,
  code128Checksum,
  code128ModuleCount,
  code128PatternWidths,
  decodeCode128B,
  encodeCode128B,
} from "./barcode-code128.ts";

test("every pattern sums to 11 modules (13 for the stop symbol)", () => {
  for (let v = 0; v <= 105; v++) {
    const widths = code128PatternWidths(v);
    assert.equal(widths.length, 6, `symbol ${v} must have 6 widths`);
    assert.equal(
      widths.reduce((a, b) => a + b, 0),
      11,
      `symbol ${v} must sum to 11 modules`,
    );
    assert.ok(widths.every((w) => w >= 1 && w <= 4), `symbol ${v} widths are 1–4`);
  }
  const stop = code128PatternWidths(CODE128_STOP);
  assert.equal(stop.length, 7);
  assert.equal(stop.reduce((a, b) => a + b, 0), 13);
});

test("spot patterns match the published Code 128 table", () => {
  assert.deepEqual(code128PatternWidths(CODE128_START_B), [2, 1, 1, 2, 1, 4]);
  assert.deepEqual(code128PatternWidths(CODE128_STOP), [2, 3, 3, 1, 1, 1, 2]);
  assert.deepEqual(code128PatternWidths(16), [1, 2, 3, 1, 2, 2]); // '0' in set B
  assert.deepEqual(code128PatternWidths(33), [1, 1, 1, 3, 2, 3]); // 'A' in set B
});

test("checksum: hand-computed values", () => {
  // "A": start 104 + 33×1 = 137; 137 mod 103 = 34.
  assert.equal(code128Checksum("A"), 34);
  // "AB": 104 + 33×1 + 34×2 = 205; 205 mod 103 = 102.
  assert.equal(code128Checksum("AB"), 102);
});

test("encode: start + data + checksum + stop, in the right order", () => {
  const widths = encodeCode128B("A");
  // start B, 'A' (33), checksum (34), stop.
  const expected = [
    ...code128PatternWidths(104),
    ...code128PatternWidths(33),
    ...code128PatternWidths(34),
    ...code128PatternWidths(106),
  ];
  assert.deepEqual(widths, expected);
  assert.equal(code128ModuleCount("A"), 11 * 3 + 13);
});

test("encode: a real product barcode", () => {
  const widths = encodeCode128B("8964000010011");
  // 13 digits → 13 data symbols + start + checksum + stop.
  assert.equal(widths.length, 6 * 15 + 7);
  assert.equal(code128ModuleCount("8964000010011"), 11 * 15 + 13);
  assert.equal(decodeCode128B(widths), "8964000010011");
});

test("decode round-trips every printable character class", () => {
  for (const value of [
    "Sugar 1kg",
    "8964000010011",
    "Milk Bread",
    "A",
    " ~!@#$%^&*()_+",
    "1234567890",
  ]) {
    assert.equal(decodeCode128B(encodeCode128B(value)), value, value);
  }
});

test("decode rejects broken sequences", () => {
  const good = encodeCode128B("TEST");
  assert.equal(decodeCode128B(good), "TEST");
  // One module wider on a data bar → unknown pattern or bad checksum.
  const broken = [...good];
  broken[8] += 1;
  assert.equal(decodeCode128B(broken), null);
  // Truncated (no stop).
  assert.equal(decodeCode128B(good.slice(0, -7)), null);
  // Empty / too short.
  assert.equal(decodeCode128B([]), null);
  assert.equal(decodeCode128B([2, 1, 1, 2, 1, 4]), null);
});

test("encode rejects empty values and control characters", () => {
  assert.throws(() => encodeCode128B(""), /needs a value/);
  assert.throws(() => encodeCode128B("a\tb"), /cannot go in a Code 128-B/);
  assert.throws(() => encodeCode128B("café"), /cannot go in a Code 128-B/);
});
