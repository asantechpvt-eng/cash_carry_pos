// Tests for lib/retail-scale-serial.ts (Wave 3 g2b) — the pure
// frame parser only; Web Serial itself is browser-native.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ScaleLineBuffer, parseScaleWeightLine } from "./retail-scale-serial.ts";

test("parses the common stable/gross frame", () => {
  assert.equal(parseScaleWeightLine("ST,GS,+  1.250 kg"), 1.25);
  assert.equal(parseScaleWeightLine("ST,GS,+0.500kg"), 0.5);
});

test("parses bare weights and grams (converted to kg)", () => {
  assert.equal(parseScaleWeightLine("  2.500 kg"), 2.5);
  assert.equal(parseScaleWeightLine("ST,GS,+2500 g"), 2.5);
  assert.equal(parseScaleWeightLine("750 G"), 0.75);
});

test("unstable and negative/zero readings yield no usable weight", () => {
  assert.equal(parseScaleWeightLine("US,NT,-  0.050 kg"), null); // negative after sign
  assert.equal(parseScaleWeightLine("ST,GS,+  0.000 kg"), null);
});

test("lines without a weight parse to null", () => {
  assert.equal(parseScaleWeightLine(""), null);
  assert.equal(parseScaleWeightLine("SCALE READY"), null);
  assert.equal(parseScaleWeightLine("ST,GS"), null);
  assert.equal(parseScaleWeightLine(null), null);
  assert.equal(parseScaleWeightLine(42), null);
});

test("the LAST number+unit on the line wins", () => {
  assert.equal(parseScaleWeightLine("TARE 0.200 kg NET 1.050 kg"), 1.05);
});

test("frame buffer reassembles lines split across chunks", () => {
  const buf = new ScaleLineBuffer();
  assert.deepEqual(buf.push("ST,GS,+  1.2"), []);
  assert.deepEqual(buf.push("50 kg\r\nST,"), [1.25]);
  assert.deepEqual(buf.push("GS,+  0.250 kg\n"), [0.25]);
  assert.deepEqual(buf.push("noise without weight\r\n"), []);
});
