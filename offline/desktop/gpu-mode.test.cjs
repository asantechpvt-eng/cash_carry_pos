// Mouse busy circle (owner Dec 23, 2026): the offline shell
// disabled GPU rendering unconditionally, so every screen painted
// through the CPU on shop PCs and the Windows busy circle never
// left the mouse — while the same screens were clean on live web
// (Chrome, GPU on). Pure helpers are unit-tested; main.cjs wiring
// is source-guarded like the other desktop tests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  GPU_FLAG_FILE,
  decideGpuMode,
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

test("only a blank/black page on the gpu falls back, once", () => {
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page at http://127.0.0.1:3100/", mode: "gpu", alreadyFellBack: false }),
    true,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page during use", mode: "software", alreadyFellBack: false }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "blank/black page at x", mode: "gpu", alreadyFellBack: true }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "page failed to load (-105)", mode: "gpu", alreadyFellBack: false }),
    false,
  );
  assert.equal(
    shouldFallbackToSoftware({ reason: "renderer gone (crashed)", mode: "gpu", alreadyFellBack: false }),
    false,
  );
});

test("main.cjs never disables hardware acceleration unconditionally", () => {
  assert.doesNotMatch(main, /^app\.disableHardwareAcceleration\(\);$/m);
  assert.match(main, /decideGpuMode\(/);
  assert.match(main, /if \(gpuModeState === "software"\) app\.disableHardwareAcceleration\(\);/);
  assert.match(main, /shouldFallbackToSoftware\(/);
});
