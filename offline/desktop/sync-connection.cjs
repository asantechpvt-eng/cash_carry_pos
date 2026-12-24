// Header Sync dot — REAL connection state (owner Dec 24, 2026:
// "sync button sath green dot tb e ho jb connect ho ni to wo
// red ho").
//
// Before this module the header dot was green whenever a sync
// config merely EXISTED on the main computer (registered once,
// maybe weeks ago, server maybe unreachable ever since) and gold
// otherwise. That was a fake signal: green did not mean the shop
// was actually syncing. Now the desktop shell reports a real
// `connected` flag in the sync-status payload, decided here:
//
//   - Main computer: connected only when it is registered
//     (non-retired serverUrl + device token), Sync is ON, and an
//     authenticated probe against the sync server
//     (GET /api/offline-sync/ping with the device token) just
//     succeeded — the server is reachable AND this device's
//     token is still valid. A registered-but-unreachable (or
//     token-rejected) main is NOT connected.
//   - Counter: a counter never talks to the sync server; its
//     dot is about the main computer. Connected only when the
//     main computer's own health endpoint answers right now.
//   - Anything else (not registered, Sync OFF, no probe result
//     yet) is NOT connected — the dot fails red, never green.
//
// The shell caches a probe for a few seconds so the header's
// frequent status polls never hammer the server or the LAN.
"use strict";

const SYNC_PROBE_CACHE_MS = 10_000;

// Which probe (if any) decides the dot for this computer.
// Returns "cloud" (sync server ping), "main" (main computer
// health) or null when no probe can prove a connection.
function planSyncProbe({ role, configured, syncEnabled } = {}) {
  if (role === "counter") return "main";
  if (role !== "main") return null;
  if (!configured) return null;
  if (syncEnabled === false) return null;
  return "cloud";
}

// The dot verdict: true only on a fresh successful probe of the
// kind planSyncProbe picked. Missing/failed probes are false.
function resolveSyncConnected({
  role,
  configured,
  syncEnabled,
  cloudProbeOk,
  mainProbeOk,
} = {}) {
  const plan = planSyncProbe({ role, configured, syncEnabled });
  if (plan === "cloud") return cloudProbeOk === true;
  if (plan === "main") return mainProbeOk === true;
  return false;
}

// Probe cache: one entry per target; a result younger than
// SYNC_PROBE_CACHE_MS is reused instead of probing again.
function probeCacheFresh(entry, now, cacheMs = SYNC_PROBE_CACHE_MS) {
  return Boolean(
    entry &&
      typeof entry.at === "number" &&
      typeof entry.ok === "boolean" &&
      now - entry.at >= 0 &&
      now - entry.at < cacheMs,
  );
}

module.exports = {
  SYNC_PROBE_CACHE_MS,
  planSyncProbe,
  resolveSyncConnected,
  probeCacheFresh,
};
