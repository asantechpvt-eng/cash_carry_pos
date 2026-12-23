// Near-realtime sync watcher pins (owner Dec 24, 2026): a local
// change must reach live in seconds and a live change must
// reach this computer in seconds — without ever breaking the
// standing gates: first import is never automatic, Upload
// First Time is manual-only, Sync OFF / Auto Sync OFF means
// nothing runs, and a run already in flight is never doubled.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  WATCH_POLL_MS,
  WATCH_DEBOUNCE_MS,
  WATCH_DELTA_MS,
  pendingChanged,
  watcherGateOpen,
  deltaDue,
} = require("./sync-watcher.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");

test("watcher timing: 5s poll, 5-10s debounce, ~30s delta", () => {
  assert.equal(WATCH_POLL_MS, 5000);
  assert.ok(WATCH_DEBOUNCE_MS >= 5000 && WATCH_DEBOUNCE_MS <= 10000);
  assert.ok(WATCH_DELTA_MS >= 25000 && WATCH_DELTA_MS <= 35000);
});

test("pendingChanged: only a real change with work waiting triggers", () => {
  assert.equal(pendingChanged(null, 3), false); // first sighting = baseline
  assert.equal(pendingChanged(0, 1), true);
  assert.equal(pendingChanged(2, 5), true);
  assert.equal(pendingChanged(5, 5), false);
  assert.equal(pendingChanged(5, 0), false); // drained, nothing to push
  assert.equal(pendingChanged(0, 0), false);
  assert.equal(pendingChanged(1, Number.NaN), false);
});

test("watcherGateOpen: every standing gate must be open", () => {
  const open = { role: "main", syncEnabled: true, autoSync: true, configured: true, running: false };
  assert.equal(watcherGateOpen(open), true);
  assert.equal(watcherGateOpen({ ...open, role: "counter" }), false);
  assert.equal(watcherGateOpen({ ...open, syncEnabled: false }), false);
  assert.equal(watcherGateOpen({ ...open, autoSync: false }), false);
  assert.equal(watcherGateOpen({ ...open, configured: false }), false);
  assert.equal(watcherGateOpen({ ...open, running: true }), false);
});

test("deltaDue: light delta run every ~30s of quiet", () => {
  assert.equal(deltaDue({ now: 100000, lastActivityAt: null }), true);
  assert.equal(deltaDue({ now: 100000, lastActivityAt: 90000 }), false);
  assert.equal(deltaDue({ now: 100000, lastActivityAt: 60000 }), true);
});

test("shell wiring: watcher runs mode auto only, through the gated soon-path", () => {
  assert.match(main, /sync-watcher\.cjs/);
  assert.match(main, /startSyncWatcher\(\)/);
  // The soon-path bypasses ONLY the interval gate, never the
  // syncEnabled / autoSync / retired-host / role / running
  // gates, and it only ever asks for an auto (delta) run.
  assert.match(main, /function syncNowSoon\(\) \{\s*\n\s*syncNow\(false, "auto", \{ soon: true \}\);/);
  assert.match(main, /if \(!opts\.soon && lastSyncRunAt/);
  // Watcher spawns no sync worker itself — syncNow owns
  // spawning, so punching is never slowed by a second process.
  assert.match(main, /pendingChanged\(lastSeenPending, count\)/);
  assert.match(main, /deltaDue\(\{/);
  assert.match(main, /watcherGateOpen\(\{/);
  assert.match(main, /WATCH_DEBOUNCE_MS/);
});
