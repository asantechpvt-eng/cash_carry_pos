"use strict";
// Near-realtime sync watcher (owner Dec 24, 2026: "live change
// offline mein foran, offline change live par foran"). Pure
// decision logic for the desktop shell's watcher; the shell
// owns the timers and the psql pending-count check.
//
// Two triggers, both delta-only and both mode "auto" (the first
// import NEVER runs from here and Upload First Time stays
// manual-only — decideSyncRun in the worker enforces both):
//  (a) outbox pending count CHANGES and rows are waiting ->
//      one sync run after a short debounce (bursts of edits
//      collapse into a single run);
//  (b) even with nothing pending locally, a light delta run
//      every DELTA_MS while Auto Sync is ON, so a change made
//      on live reaches this computer in seconds, not at the
//      owner's (possibly hours-long) sync interval.
// Every gate stays: role main only, syncEnabled OFF or
// autoSync OFF -> nothing, no sync config -> nothing, a run
// already in flight -> nothing (the worker/shell duplicate
// guard is never bypassed).

const WATCH_POLL_MS = 5_000;
const WATCH_DEBOUNCE_MS = 8_000;
const WATCH_DELTA_MS = 30_000;

/** A trigger-worthy change: the count moved AND work waits. */
function pendingChanged(prevCount, nextCount) {
  if (typeof nextCount !== "number" || !Number.isFinite(nextCount)) return false;
  if (prevCount === null || prevCount === undefined) return false;
  return nextCount !== prevCount && nextCount > 0;
}

/** Shared gate for every watcher trigger. */
function watcherGateOpen({ role, syncEnabled, autoSync, configured, running }) {
  return (
    role === "main" &&
    syncEnabled !== false &&
    autoSync !== false &&
    configured === true &&
    running !== true
  );
}

/** Is the periodic light delta run due? lastActivityAt is the
 *  last watcher/sync activity the shell knows about (a manual
 *  or interval run also resets the delta clock — no need to
 *  run again right after one). */
function deltaDue({ now, lastActivityAt, deltaMs = WATCH_DELTA_MS }) {
  if (!Number.isFinite(now)) return false;
  if (!lastActivityAt) return true;
  return now - lastActivityAt >= deltaMs;
}

module.exports = {
  WATCH_POLL_MS,
  WATCH_DEBOUNCE_MS,
  WATCH_DELTA_MS,
  pendingChanged,
  watcherGateOpen,
  deltaDue,
};
