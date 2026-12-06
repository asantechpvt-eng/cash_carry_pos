// Pins for the Retail Home premium graphs' pure math
// (lib/retail-home-graphs.ts): donut layout, percent-change
// rounding (must match the Retail Dashboard), count-up easing
// and the smooth trend path.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countUpValue,
  donutSegments,
  easeOutCubic,
  pctChange,
  smoothPath,
} from "./retail-home-graphs.ts";

test("donutSegments splits the circumference by share, in order", () => {
  const segs = donutSegments(
    [
      { key: "cash", value: 300 },
      { key: "card", value: 100 },
      { key: "credit", value: 100 },
    ],
    100,
  );
  assert.equal(segs.length, 3);
  assert.equal(segs[0].dash, 60);
  assert.equal(segs[0].offset, 0);
  assert.equal(segs[0].pct, 60);
  assert.equal(segs[1].dash, 20);
  assert.equal(segs[1].offset, -60);
  assert.equal(segs[2].dash, 20);
  assert.equal(segs[2].offset, -80);
});

test("donutSegments shaves the gap off non-zero segments only", () => {
  const segs = donutSegments(
    [
      { key: "cash", value: 50 },
      { key: "card", value: 0 },
      { key: "credit", value: 50 },
    ],
    100,
    2,
  );
  assert.equal(segs[0].dash, 48);
  assert.equal(segs[1].dash, 0);
  assert.equal(segs[1].offset, -50);
  assert.equal(segs[2].dash, 48);
  assert.equal(segs[2].offset, -50);
});

test("donutSegments with a zero total renders nothing, never NaN", () => {
  const segs = donutSegments(
    [
      { key: "cash", value: 0 },
      { key: "card", value: 0 },
    ],
    100,
  );
  for (const s of segs) {
    assert.equal(s.dash, 0);
    assert.equal(s.fraction, 0);
    assert.equal(s.pct, 0);
    assert.ok(Number.isFinite(s.offset));
  }
});

test("pctChange matches the dashboard rounding, null on no base", () => {
  assert.equal(pctChange(150, 100), 50);
  assert.equal(pctChange(80, 100), -20);
  assert.equal(pctChange(1, 3), -66.7);
  assert.equal(pctChange(100, 0), null);
  assert.equal(pctChange(0, 0), null);
});

test("easeOutCubic/countUpValue run 0 → target monotonically", () => {
  assert.equal(easeOutCubic(0), 0);
  assert.equal(easeOutCubic(1), 1);
  assert.equal(countUpValue(1000, 0), 0);
  assert.equal(countUpValue(1000, 1), 1000);
  let prev = -1;
  for (let i = 0; i <= 10; i++) {
    const v = countUpValue(123456, i / 10);
    assert.ok(v >= prev, `monotonic at ${i}`);
    prev = v;
  }
  assert.equal(countUpValue(123456, 1), 123456);
});

test("smoothPath passes through every point", () => {
  assert.equal(smoothPath([]), "");
  assert.equal(smoothPath([{ x: 1, y: 2 }]), "M 1,2");
  const d = smoothPath([
    { x: 0, y: 10 },
    { x: 10, y: 0 },
    { x: 20, y: 10 },
  ]);
  assert.ok(d.startsWith("M 0,10"));
  assert.ok(d.includes("10,0"));
  assert.ok(d.endsWith("20,10"));
});
