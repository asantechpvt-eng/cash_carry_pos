// Counter check-loop guards (audit Dec 18, 2026). Pure helpers
// here (unit-tested); main.cjs owns the timer and the window.
//
// 1. Loop generation: role reset / re-boot must cancel the old
//    counter check loop. A stale loop acting on the new window
//    hijacks the setup/main screen and loops accumulate.
// 2. LAN update safe moment: a reconnect alone is NOT a safe
//    moment — the bill screen may be open with a live draft.
//    Only not-yet-connected, the waiting (data:) screen, or the
//    login screen may start a counter update install.
// 3. Discovery sweep throttle: the unicast subnet sweep is
//    ~2500 packets; while waiting it ran every check cycle.
//    Broadcast + saved main host still go out every cycle.

const SWEEP_INTERVAL_MS = 30_000;
// Main feed update was checked once per boot; a main computer
// left on for days never saw a newer version. Background
// recheck only — install still needs the manual Update click.
const FEED_UPDATE_RECHECK_MS = 6 * 60 * 60 * 1000;

function createLoopGeneration() {
  let generation = 0;
  return {
    /** Start a new loop; every older loop becomes stale. */
    next() { generation += 1; return generation; },
    /** Cancel the current loop without starting a new one. */
    cancel() { generation += 1; },
    isCurrent(candidate) { return candidate === generation; },
  };
}

function isLanUpdateSafeMoment({ connectedHost, everConnected, url }) {
  const current = String(url || "");
  if (current.startsWith("data:") || current.includes("/login")) return true;
  // Not-yet-connected (boot) is safe; once connected, a dropped
  // connection keeps the bill screen up, so connectedHost null
  // after that must not count as safe.
  return connectedHost === null && !everConnected;
}

function sweepDue(lastSweepAt, now, intervalMs = SWEEP_INTERVAL_MS) {
  if (!lastSweepAt) return true;
  return now - lastSweepAt >= intervalMs;
}

// Main-off popup (owner Dec 23, 2026): when the main computer
// goes off, the counter screen shows the "Main computer
// disconnected" popup — POS closed, draft safe, and the POS
// reopens by itself on reconnect. A momentary signal blip (the
// few seconds of a main restart or update) does NOT show the
// popup: the grace count starts at the first failed check, and
// the popup appears only when the grace passes and the main is
// still not found. An explicit owner disconnect does not show
// this popup — it has its own screen.
const MAIN_OFF_POPUP_GRACE_MS = 10_000;

function shouldShowMainOffPopup({
  everConnected,
  disconnectedByOwner,
  popupShown,
  lostSince,
  now,
  graceMs = MAIN_OFF_POPUP_GRACE_MS,
}) {
  if (!everConnected) return false; // boot/waiting: the full off screen is already up
  if (disconnectedByOwner) return false; // owner disconnect has its own screen
  if (popupShown) return false; // already shown once — do not load again
  if (!lostSince) return false; // it only just dropped; the grace period is running
  return now - lostSince >= graceMs;
}

module.exports = {
  SWEEP_INTERVAL_MS,
  FEED_UPDATE_RECHECK_MS,
  MAIN_OFF_POPUP_GRACE_MS,
  createLoopGeneration,
  isLanUpdateSafeMoment,
  sweepDue,
  shouldShowMainOffPopup,
};
