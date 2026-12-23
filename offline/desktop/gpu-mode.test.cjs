// Mouse busy circle (owner Dec 23, 2026): the offline shell
// disabled GPU rendering unconditionally, so every screen painted
// through the CPU on shop PCs and the Windows busy circle never
// left the mouse — while the same screens were clean on live web
// (Chrome, GPU on). Pure helpers are unit-tested; main.cjs wiring
// is source-guarded like the other desktop tests.
//
// v1.1.150 par bhi circle: the GPU safety net itself was flagging
// healthy PCs — one paint probe whose JS timed out on a busy
// renderer counted as "blank" and wrote the PERMANENT software
// flag. The pins below lock the three guards: tri-state probe
// streak, confirmed-blank streak before fallback, and the flag's
// version gate (an old flag earns a fresh GPU trial on update).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  GPU_FLAG_FILE,
  BLANK_FALLBACK_STREAK,
  flagApplies,
  bootFlagPlan,
  decideGpuMode,
  nextBlankStreak,
  shouldFallbackToSoftware,
} = require("./gpu-mode.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");

test("gpu is the default rendering mode", () => {
  assert.equal(decideGpuMode({ flag: null, envForce: false }), "gpu");
  assert.equal(decideGpuMode({ flag: {}, envForce: false }), "gpu");
  assert.equal(decideGpuMode({ flag: { software: false }, envForce: false }), "gpu");
  assert.equal(decideGpuMode(), "gpu");
});

test("persisted flag or env override forces software mode", () => {
  assert.equal(decideGpuMode({ flag: { software: true }, envForce: false }), "software");
  assert.equal(decideGpuMode({ flag: null, envForce: true }), "software");
  assert.equal(GPU_FLAG_FILE, "gpu-software.json");
});

test("a flag from an older version earns a fresh GPU trial", () => {
  // Every flag written before versions were recorded has no
  // version field — those PCs (owner's main included) must retry
  // the GPU once on the new build, not stay on CPU rendering.
  assert.equal(flagApplies({ software: true }, "1.1.151"), false);
  assert.equal(flagApplies({ software: true, version: "1.1.148" }, "1.1.151"), false);
  assert.equal(flagApplies({ software: true, version: "1.1.151" }, "1.1.151"), true);
  assert.equal(flagApplies({ software: false, version: "1.1.151" }, "1.1.151"), false);
  assert.equal(flagApplies(null, "1.1.151"), false);
  assert.equal(
    decideGpuMode({ flag: { software: true, version: "1.1.148" }, envForce: false, currentVersion: "1.1.151" }),
    "gpu",
  );
  assert.equal(
    decideGpuMode({ flag: { software: true, version: "1.1.151" }, envForce: false, currentVersion: "1.1.151" }),
    "software",
  );
  // Env override is a support instruction: it wins over the gate.
  assert.equal(
    decideGpuMode({ flag: { software: true, version: "1.1.148" }, envForce: true, currentVersion: "1.1.151" }),
    "software",
  );
});

test("unknown probes never grow the blank streak", () => {
  assert.equal(nextBlankStreak(0, "blank"), 1);
  assert.equal(nextBlankStreak(1, "blank"), 2);
  assert.equal(nextBlankStreak(2, "unknown"), 2);
  assert.equal(nextBlankStreak(2, "painted"), 0);
  assert.equal(nextBlankStreak(0, "unknown"), 0);
  assert.equal(nextBlankStreak(undefined, "blank"), 1);
});

test("error pages never grow the blank streak (v1.1.152 warm-up loophole)", () => {
  // The page PAINTED "server error" text: the GPU worked, the
  // local server was still warming up. Three error loads in a
  // row at boot must leave the streak at zero — only genuinely
  // empty pages count toward the GPU fallback.
  assert.equal(nextBlankStreak(0, "error"), 0);
  assert.equal(nextBlankStreak(2, "error"), 2);
  let streak = 0;
  for (const probe of ["error", "error", "error", "error"]) streak = nextBlankStreak(streak, probe);
  assert.equal(streak, 0);
  // An error sandwiched between real blanks neither grows nor
  // resets the streak.
  streak = 0;
  for (const probe of ["blank", "error", "blank"]) streak = nextBlankStreak(streak, probe);
  assert.equal(streak, 2);
  // And an "error page" recovery reason can never trigger the
  // fallback, whatever the streak.
  assert.equal(
    shouldFallbackToSoftware({ reason: "error page at http://127.0.0.1:3100/", mode: "gpu", alreadyFellBack: false, blankStreak: 9 }),
    false,
  );
});

test("the software flag is one-shot: applied once, then consumed (permanent hal)", () => {
  // No flag: nothing to apply, nothing to consume.
  assert.deepEqual(bootFlagPlan(null, "1.1.153"), { applySoftware: false, consume: false });
  // Current-version flag: this boot runs software, and the flag
  // is consumed — the NEXT boot decides from a clean slate, so
  // a falsely flagged PC heals itself on the following start
  // with no update and no file deletion by hand.
  assert.deepEqual(
    bootFlagPlan({ software: true, version: "1.1.153" }, "1.1.153"),
    { applySoftware: true, consume: true },
  );
  // After consumption the same PC boots GPU again.
  assert.equal(
    decideGpuMode({ flag: null, envForce: false, currentVersion: "1.1.153" }),
    "gpu",
  );
  // Stale flags are consumed as cleanup without applying.
  assert.deepEqual(
    bootFlagPlan({ software: true, version: "1.1.148" }, "1.1.153"),
    { applySoftware: false, consume: true },
  );
  assert.deepEqual(
    bootFlagPlan({ software: true }, "1.1.153"),
    { applySoftware: false, consume: true },
  );
  // main.cjs wiring: the boot block consumes via the plan.
  assert.match(main, /const flagPlan = bootFlagPlan\(gpuFlag, VERSION\);/);
  assert.match(main, /if \(flagPlan\.consume\)/);
  assert.match(main, /software rendering never carries past one boot/);
});

test("only a confirmed blank streak on the gpu falls back, once", () => {
  assert.equal(BLANK_FALLBACK_STREAK, 3);
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page at http://127.0.0.1:3100/", mode: "gpu", alreadyFellBack: false, blankStreak: BLANK_FALLBACK_STREAK }),
    true,
  );
  // One or two blanks (a busy moment, a slow first paint) never flag the PC.
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page during use", mode: "gpu", alreadyFellBack: false, blankStreak: 1 }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page during use", mode: "gpu", alreadyFellBack: false, blankStreak: 2 }),
    false,
  );
  // No confirmed streak passed = no fallback at all.
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page at x", mode: "gpu", alreadyFellBack: false }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page during use", mode: "software", alreadyFellBack: false, blankStreak: 9 }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page at x", mode: "gpu", alreadyFellBack: true, blankStreak: 9 }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "page failed to load (-105)", mode: "gpu", alreadyFellBack: false, blankStreak: 9 }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "renderer gone (crashed)", mode: "gpu", alreadyFellBack: false, blankStreak: 9 }),
    false,
  );
});

test("main.cjs never disables hardware acceleration unconditionally", () => {
  assert.doesNotMatch(main, /^app\.disableHardwareAcceleration\(\);$/m);
  assert.match(main, /decideGpuMode\(/);
  assert.match(main, /if \(gpuModeState === "software"\) app\.disableHardwareAcceleration\(\);/);
  assert.match(main, /shouldFallbackToSoftware\(/);
});

test("main.cjs probe separates error pages from GPU blanks and logs the real GPU status", () => {
  // The in-page probe returns 'error' for painted error text and
  // 'blank' only for a genuinely empty page.
  assert.match(main, /return 'error';return text\.length>0/);
  assert.match(main, /outcome\.value === "error"/);
  // Error pages still recover, under a reason that can never
  // match the blank/black GPU fallback.
  assert.match(main, /doRecover\(`error page at \$\{url\}`\)/);
  assert.match(main, /doRecover\(`error page during use at \$\{url\}`\)/);
  // offline-pos.log must settle the rendering question on its
  // own: actual Chromium GPU feature status + device, and every
  // GPU process exit.
  assert.match(main, /GPU status: gpu_compositing=/);
  assert.match(main, /app\.getGPUFeatureStatus\(\)/);
  assert.match(main, /GPU process gone/);
});

test("main.cjs probe is tri-state and the flag records its version", () => {
  // A timed-out probe resolves "unknown", never "blank".
  assert.match(main, /if \(!outcome\.settled\) return "unknown";/);
  assert.match(main, /blankStreak = nextBlankStreak\(blankStreak, probe\);/);
  // The persisted flag carries the writing version (the gate).
  assert.match(main, /JSON\.stringify\(\{ software: true, version: VERSION,/);
  // Boot decides with the current version and logs the mode.
  assert.match(main, /currentVersion: VERSION,/);
  assert.match(main, /Rendering mode: \$\{gpuModeState\}/);
});
