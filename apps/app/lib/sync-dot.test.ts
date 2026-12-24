import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { offlineDeviceConnected } from "./offline-sync-settings.ts";
import { syncDotConnected } from "./sync-dot.ts";

// Owner Dec 24, 2026: "sync button sath green dot tb e ho jb
// connect ho ni to wo red ho" — green only on a REAL connection.

test("dot: real connected flag wins over configured", () => {
  assert.equal(syncDotConnected({ connected: true, configured: false }), true);
  assert.equal(syncDotConnected({ connected: false, configured: true }), false);
  assert.equal(syncDotConnected({ connected: true, configured: true }), true);
  assert.equal(syncDotConnected({ connected: false, configured: false }), false);
});

test("dot: no info is never green", () => {
  assert.equal(syncDotConnected(null), false);
  assert.equal(syncDotConnected(undefined), false);
  assert.equal(syncDotConnected({}), false);
});

test("dot: older builds without the flag fall back to configured", () => {
  assert.equal(syncDotConnected({ configured: true }), true);
  assert.equal(syncDotConnected({ configured: false }), false);
  assert.equal(syncDotConnected({ connected: null, configured: true }), true);
});

const NOW = Date.parse("2026-12-24T05:00:00.000Z");
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

test("live connected: fresh device contact is connected", () => {
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(1), syncEnabled: true, intervalMinutes: 5, now: NOW }),
    true,
  );
  // Default 5-minute interval: window is 15 minutes minimum.
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(14), syncEnabled: true, intervalMinutes: 5, now: NOW }),
    true,
  );
});

test("live connected: stale device contact is NOT connected", () => {
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(16), syncEnabled: true, intervalMinutes: 5, now: NOW }),
    false,
  );
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(60 * 24 * 30), syncEnabled: true, intervalMinutes: 5, now: NOW }),
    false,
  );
});

test("live connected: window follows the sync interval", () => {
  // Hourly sync: two intervals + grace = 125 minutes.
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(120), syncEnabled: true, intervalMinutes: 60, now: NOW }),
    true,
  );
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(130), syncEnabled: true, intervalMinutes: 60, now: NOW }),
    false,
  );
});

test("live connected: never seen, sync off, or bad stamp is NOT connected", () => {
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: null, syncEnabled: true, intervalMinutes: 5, now: NOW }),
    false,
  );
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: minsAgo(1), syncEnabled: false, intervalMinutes: 5, now: NOW }),
    false,
  );
  assert.equal(
    offlineDeviceConnected({ lastSeenAt: "not-a-date", syncEnabled: true, intervalMinutes: 5, now: NOW }),
    false,
  );
});

test("header dots: green on connected, red otherwise, gold gone", () => {
  const shell = readFileSync(
    new URL("../app/components/AppShell.tsx", import.meta.url),
    "utf8",
  );
  assert.match(shell, /syncDotConnected\(syncInfo\)/);
  assert.match(shell, /syncDotConnected\(liveSync\)/);
  assert.ok(
    !shell.includes('syncInfo.configured ? "bg-[#34d399]" : "bg-[#f5c542]"'),
    "offline header dot must not fall back to the gold not-connected colour",
  );
  assert.ok(
    !shell.includes('liveSync.configured ? "bg-[#34d399]" : "bg-[#f5c542]"'),
    "live header dot must not fall back to the gold not-connected colour",
  );
});

test("live sync settings API reports the real connected flag", () => {
  const route = readFileSync(
    new URL("../app/api/retail/settings/offline-sync/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /connected: offlineDeviceConnected\(/);
});

test("offline ping endpoint is device-token authorised", () => {
  const route = readFileSync(
    new URL("../app/api/offline-sync/ping/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(route, /deviceAuthorized\(req\)/);
});
