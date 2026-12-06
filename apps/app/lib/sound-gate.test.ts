// Sound gate tests — run: node --test lib/sound-gate.test.ts
// (from apps/app). The gate is pure: these pin the anti-spam rules
// the bell client relies on — same-kind collapse inside 2 s, 1 s
// global spacing between different kinds, and a 6-per-10 s burst
// cap — plus the one invariant behind all of them: a collapsed ring
// is NOT recorded as played (the window is measured from rings
// that actually sounded).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSoundGate } from "./sound-gate.ts";

test("soundGate: the first ring of a kind always plays", () => {
  const gate = createSoundGate();
  assert.equal(gate.shouldPlay("chime", 0), true);
});

test("soundGate: same kind inside 2 s collapses, after 2 s rings again", () => {
  const gate = createSoundGate();
  assert.equal(gate.shouldPlay("chime", 0), true);
  assert.equal(gate.shouldPlay("chime", 500), false);
  assert.equal(gate.shouldPlay("chime", 1_999), false);
  assert.equal(gate.shouldPlay("chime", 2_000), true);
});

test("soundGate: a collapsed attempt does not extend the window", () => {
  const gate = createSoundGate();
  assert.equal(gate.shouldPlay("chime", 0), true);
  assert.equal(gate.shouldPlay("chime", 1_500), false);
  // Measured from the ring that PLAYED (t=0), not the collapsed one.
  assert.equal(gate.shouldPlay("chime", 2_000), true);
});

test("soundGate: different kinds are spaced 1 s apart globally", () => {
  const gate = createSoundGate();
  assert.equal(gate.shouldPlay("chime", 0), true);
  assert.equal(gate.shouldPlay("warn", 999), false);
  assert.equal(gate.shouldPlay("warn", 1_000), true);
});

test("soundGate: burst cap — at most 6 rings in any 10 s window", () => {
  const gate = createSoundGate();
  const kinds = ["a", "b", "c", "d", "e", "f"];
  kinds.forEach((k, i) => {
    assert.equal(gate.shouldPlay(k, i * 1_000), true, `${k} at ${i}s`);
  });
  // A 7th distinct kind 1 s later is inside the burst window.
  assert.equal(gate.shouldPlay("g", 6_000), false);
  // Once the oldest ring slides out of the 10 s window, room frees.
  assert.equal(gate.shouldPlay("g", 10_000), true);
});

test("soundGate: reset forgets every recorded ring", () => {
  const gate = createSoundGate();
  assert.equal(gate.shouldPlay("chime", 0), true);
  gate.reset();
  assert.equal(gate.shouldPlay("chime", 100), true);
});

test("soundGate: custom windows are honoured", () => {
  const gate = createSoundGate({
    perKindWindowMs: 100,
    globalMinIntervalMs: 10,
    burstMax: 2,
    burstWindowMs: 1_000,
  });
  assert.equal(gate.shouldPlay("chime", 0), true);
  assert.equal(gate.shouldPlay("chime", 50), false); // per-kind 100 ms
  assert.equal(gate.shouldPlay("ding", 60), true); // global 10 ms ok
  assert.equal(gate.shouldPlay("blip", 100), false); // burst cap 2/1 s
  assert.equal(gate.shouldPlay("blip", 1_001), true); // window slid
});
