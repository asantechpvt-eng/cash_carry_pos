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

const GPU_FLAG_FILE = "gpu-software.json";

/** Decide the rendering mode for this boot.
 *  flag: parsed gpu-software.json contents (or null).
 *  envForce: CC_FORCE_SOFTWARE_GPU=1 was set. */
function decideGpuMode({ flag, envForce } = {}) {
  if (envForce) return "software";
  if (flag && flag.software === true) return "software";
  return "gpu";
}

/** A blank/black page is the one failure software rendering was
 *  added for. Only that (not a load error, not a crash) falls
 *  back, only while on the GPU, and only once per boot — the
 *  persisted flag makes the next boot start in software mode, so
 *  there is no fallback loop. */
function shouldFallbackToSoftware({ reason, mode, alreadyFellBack } = {}) {
  if (mode !== "gpu" || alreadyFellBack) return false;
  return /blank\/black page/i.test(String(reason || ""));
}

module.exports = { GPU_FLAG_FILE, decideGpuMode, shouldFallbackToSoftware };
