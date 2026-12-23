// GPU rendering mode (owner Dec 23, 2026: offline app mein mouse
// ke saath loading circle khatam hi nahi hota tha, live web par
// wahi screens theek thay).
//
// The difference between live web and the offline app: live web
// runs in Chrome with GPU rendering, while the desktop shell
// called app.disableHardwareAcceleration() unconditionally, so
// EVERY screen (till, dashboard) painted through the CPU on the
// shop PCs. Even the small always-on repaints (till clock ticking
// every second, blinking carets, spinners, dashboard refreshes)
// became full CPU repaints, the renderer kept falling behind, and
// Windows kept showing the working-in-background circle beside
// the mouse. The request-side causes (polls, realtime retries)
// were already fixed and live was clean — this was the remaining
// offline-only one.
//
// Now: GPU rendering is the default. Software rendering stays as
// the safety net for the old black/blank-screen PCs it was added
// for: if the paint probe finds a blank/black page while running
// on the GPU, the shell writes the flag below and reopens once in
// software mode, and that PC stays in software mode from then on.
// The env override CC_FORCE_SOFTWARE_GPU=1 forces software mode
// for support visits.
//
// (Dec 23, v1.1.150 par bhi circle — asal loophole) The fallback
// above trusted ONE paint probe, and the probe raced the page JS
// against a 3-second timer: on a busy shop PC the probe JS often
// answers late or not at all, the race resolved "blank", and a
// perfectly good page was treated as a blank/black GPU failure.
// One such moment wrote the flag and put the PC on CPU rendering
// PERMANENTLY (the flag lives in the data folder, updates never
// touch it) — the exact condition that spins the busy circle, so
// the "fix" itself kept re-creating the bug on owner PCs, v1.1.150
// included. Three guards now close that hole:
//   1. A probe that times out or errors is "unknown", never
//      "blank" — only JS that actually ran and reported an empty
//      page counts as blank.
//   2. The GPU fallback needs BLANK_FALLBACK_STREAK confirmed
//      blanks in a row (a real GPU-blank page stays blank across
//      reloads; a busy moment does not).
//   3. The persisted flag carries the app version that wrote it
//      and only applies to that version — every update gives the
//      PC one fresh GPU trial under the new guards, so a falsely
//      flagged PC heals itself on the next update instead of
//      staying on CPU rendering forever.

const GPU_FLAG_FILE = "gpu-software.json";

/** Consecutive confirmed-blank probes required before a GPU boot
 *  may fall back to software rendering. */
const BLANK_FALLBACK_STREAK = 3;

/** Does a persisted flag apply to this boot? Only when it was
 *  written by the SAME app version: a flag from an older version
 *  (including every flag written before versions were recorded)
 *  earns one fresh GPU trial under the current guards. The env
 *  override is separate and always applies. */
function flagApplies(flag, currentVersion) {
  if (!flag || flag.software !== true) return false;
  if (!currentVersion) return true;
  return flag.version === currentVersion;
}

/** One-shot flag plan for this boot (permanent hal, Dec 23:
 *  owner ne kaha aadha adhura nahi — pakka solution). The flag
 *  is written exactly once, by the GPU fallback, immediately
 *  before its relaunch — so ANY later boot that can see the
 *  flag is the boot the flag was written for. That boot applies
 *  it (when the version gate passes) and CONSUMES it: the file
 *  is deleted, so software rendering can never carry past one
 *  boot. A falsely flagged healthy PC therefore loses at most
 *  ONE boot to CPU painting and heals itself on the next start
 *  without any update; a truly blank-GPU PC re-detects its
 *  blank page on the GPU boot and re-flags, ending that same
 *  session in software mode via the fallback relaunch — it is
 *  never stuck either way. A stale flag (older version) is
 *  consumed as cleanup without applying. */
function bootFlagPlan(flag, currentVersion) {
  if (!flag) return { applySoftware: false, consume: false };
  return { applySoftware: flagApplies(flag, currentVersion), consume: true };
}

/** Decide the rendering mode for this boot.
 *  flag: parsed gpu-software.json contents (or null).
 *  envForce: CC_FORCE_SOFTWARE_GPU=1 was set.
 *  currentVersion: this build's version (flag version gate). */
function decideGpuMode({ flag, envForce, currentVersion } = {}) {
  if (envForce) return "software";
  if (flagApplies(flag, currentVersion)) return "software";
  return "gpu";
}

/** Fold one paint-probe result into the blank streak.
 *  "painted" resets it, "blank" grows it, "unknown" (probe timed
 *  out / errored — the renderer was busy, not blank) leaves it
 *  exactly where it was. "error" (the page PAINTED an error
 *  message — the local server was warming up or hiccuped; the
 *  GPU demonstrably rendered that text) also leaves it exactly
 *  where it was: an error page is not a GPU blank, and during
 *  the slow database warm-up at boot it can repeat load after
 *  load, which is exactly how a healthy PC got flagged for the
 *  current version in v1.1.152. */
function nextBlankStreak(streak, probe) {
  const cur = Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0;
  if (probe === "painted") return 0;
  if (probe === "blank") return cur + 1;
  return cur;
}

/** A blank/black page is the one failure software rendering was
 *  added for. Only that (not a load error, not a crash) falls
 *  back, only while on the GPU, only once per boot — and now only
 *  after BLANK_FALLBACK_STREAK confirmed blanks in a row, so one
 *  busy moment can never flag a healthy PC again. Callers that do
 *  not pass blankStreak are treated as having no confirmed streak
 *  and never fall back. */
function shouldFallbackToSoftware({ reason, mode, alreadyFellBack, blankStreak } = {}) {
  if (mode !== "gpu" || alreadyFellBack) return false;
  if (!/blank\/black page/i.test(String(reason || ""))) return false;
  return Number(blankStreak) >= BLANK_FALLBACK_STREAK;
}

module.exports = {
  GPU_FLAG_FILE,
  BLANK_FALLBACK_STREAK,
  flagApplies,
  bootFlagPlan,
  decideGpuMode,
  nextBlankStreak,
  shouldFallbackToSoftware,
};
