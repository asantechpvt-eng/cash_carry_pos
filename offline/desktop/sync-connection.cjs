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

/** Test Connection (owner Dec 24, 2026): the popup's explicit
 *  test must give a plain verdict, not a silent dot. The test
 *  is a FRESH probe (never the cached one):
 *   - configured main: an authenticated ping. 200 = connected
 *     for real; 401/403 = the server answered but this
 *     computer's sign-in is no longer accepted (reconnect);
 *     any other status or a network failure = not reachable.
 *   - unconfigured: an unauthenticated ping against the typed
 *     address. 401 proves the address is a live sync server
 *     (it refused the missing token, as it should); 200
 *     without a token would be wrong and is treated as not a
 *     sync server; network failure = not reachable. */
function classifySyncPing({ status, networkError, withToken } = {}) {
  if (networkError) {
    return {
      ok: false,
      reachable: false,
      message: "Not connected — the sync server could not be reached. Check the internet connection and the sync server address.",
    };
  }
  if (status === 200) {
    return withToken
      ? { ok: true, reachable: true, message: "Connected — the sync server answered and accepted this main computer." }
      : { ok: false, reachable: true, message: "That address answered but is not accepting sync sign-ins. Check the address." };
  }
  if (status === 401 || status === 403) {
    return withToken
      ? { ok: false, reachable: true, message: "Not connected — the sync server answered but this computer's sign-in is no longer accepted. Use Reconnect and sign in again." }
      : { ok: false, reachable: true, message: "The sync server is reachable. Sign in below to connect this main computer." };
  }
  if (typeof status === "number" && status > 0) {
    return {
      ok: false,
      reachable: true,
      message: `Not connected — the sync server answered with an error (${status}). Try again in a moment.`,
    };
  }
  return {
    ok: false,
    reachable: false,
    message: "Not connected — the sync server could not be reached. Check the internet connection and the sync server address.",
  };
}

/** Human reason the connection is down, for the popup's big
 *  status card — first matching cause wins. */
function syncDisconnectReason({ role, configured, syncEnabled, probeOk, lastError } = {}) {
  if (role === "counter") {
    return probeOk ? null : "The main computer is not reachable from this counter right now.";
  }
  if (!configured) return "This main computer is not signed in to the sync server yet.";
  if (syncEnabled === false) return "Sync is OFF. Turn Sync ON to connect.";
  if (probeOk) return null;
  if (lastError) return `The last sync reported: ${String(lastError).slice(0, 160)}`;
  return "The sync server is not reachable right now. Check the internet connection.";
}

module.exports = {
  SYNC_PROBE_CACHE_MS,
  planSyncProbe,
  resolveSyncConnected,
  probeCacheFresh,
  classifySyncPing,
  syncDisconnectReason,
};
