// Header Sync dot real-connection pins (owner Dec 24, 2026):
// green only when actually connected, red otherwise. Registered
// once is NOT connected; the verdict needs a fresh successful
// probe of the right kind for the computer's role.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  SYNC_PROBE_CACHE_MS,
  planSyncProbe,
  resolveSyncConnected,
  probeCacheFresh,
  classifySyncPing,
  syncDisconnectReason,
} = require("./sync-connection.cjs");

test("main computer probes the sync server only when registered and Sync is ON", () => {
  assert.equal(planSyncProbe({ role: "main", configured: true, syncEnabled: true }), "cloud");
  assert.equal(planSyncProbe({ role: "main", configured: true, syncEnabled: undefined }), "cloud");
  assert.equal(planSyncProbe({ role: "main", configured: false, syncEnabled: true }), null);
  assert.equal(planSyncProbe({ role: "main", configured: true, syncEnabled: false }), null);
});

test("counter probes the main computer, never the sync server", () => {
  assert.equal(planSyncProbe({ role: "counter", configured: false, syncEnabled: true }), "main");
  assert.equal(planSyncProbe({ role: "counter", configured: true, syncEnabled: false }), "main");
  assert.equal(planSyncProbe({ role: "setup", configured: true, syncEnabled: true }), null);
  assert.equal(planSyncProbe({}), null);
});

test("connected only on a fresh successful probe of the planned kind", () => {
  assert.equal(
    resolveSyncConnected({ role: "main", configured: true, syncEnabled: true, cloudProbeOk: true }),
    true,
  );
  // Registered but the server did not answer / token rejected.
  assert.equal(
    resolveSyncConnected({ role: "main", configured: true, syncEnabled: true, cloudProbeOk: false }),
    false,
  );
  // No probe result yet is never green.
  assert.equal(
    resolveSyncConnected({ role: "main", configured: true, syncEnabled: true, cloudProbeOk: undefined }),
    false,
  );
  // A main-computer probe can never paint the main dot green.
  assert.equal(
    resolveSyncConnected({ role: "main", configured: true, syncEnabled: true, mainProbeOk: true }),
    false,
  );
  // Counter: only the main health probe counts.
  assert.equal(resolveSyncConnected({ role: "counter", mainProbeOk: true }), true);
  assert.equal(resolveSyncConnected({ role: "counter", mainProbeOk: false }), false);
  assert.equal(resolveSyncConnected({ role: "counter", cloudProbeOk: true }), false);
});

test("probe cache reuses only fresh boolean results", () => {
  const now = 1_000_000;
  assert.equal(probeCacheFresh({ at: now - 1, ok: true }, now), true);
  assert.equal(probeCacheFresh({ at: now - SYNC_PROBE_CACHE_MS, ok: true }, now), false);
  assert.equal(probeCacheFresh({ at: now - 1, ok: "yes" }, now), false);
  assert.equal(probeCacheFresh(null, now), false);
  assert.equal(probeCacheFresh({ at: now + 5, ok: true }, now), false);
});

test("test-connection verdicts are plain and honest", () => {
  assert.equal(classifySyncPing({ status: 200, withToken: true }).ok, true);
  const noToken200 = classifySyncPing({ status: 200, withToken: false });
  assert.equal(noToken200.ok, false);
  const preSignIn = classifySyncPing({ status: 401, withToken: false });
  assert.equal(preSignIn.reachable, true);
  assert.match(preSignIn.message, /reachable/);
  const staleToken = classifySyncPing({ status: 401, withToken: true });
  assert.equal(staleToken.ok, false);
  assert.match(staleToken.message, /Reconnect/);
  const down = classifySyncPing({ networkError: true, withToken: true });
  assert.equal(down.reachable, false);
});

test("disconnect reason names the first real cause", () => {
  assert.match(
    syncDisconnectReason({ role: "main", configured: false, syncEnabled: true }),
    /not signed in/,
  );
  assert.match(
    syncDisconnectReason({ role: "main", configured: true, syncEnabled: false }),
    /Sync is OFF/,
  );
  assert.equal(
    syncDisconnectReason({ role: "main", configured: true, syncEnabled: true, probeOk: true }),
    null,
  );
  assert.match(
    syncDisconnectReason({ role: "counter", probeOk: false }),
    /main computer is not reachable/,
  );
});

test("shell wires the probe into sync-status and ships the module", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /require\("\.\/sync-connection\.cjs"\)/);
  assert.match(main, /connected = resolveSyncConnected\(/);
  assert.match(main, /\/api\/offline-sync\/ping/);
  const pkg = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf8"));
  const files = pkg.build.files;
  assert.ok(files.includes("sync-connection.cjs"), "sync-connection.cjs must be packaged");
});
