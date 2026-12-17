// Main startup watchdog plan (owner Dec 16: update ke baad app
// auto open nahi, "Starting database" par atka, phir "POS could
// not start / taking too long"). Splash par hamesha ke liye nahi
// rukna: bounded wait, wajah log, stale process/database saaf
// band kar ke relaunch, phir bhi na khule to Retry screen.
// Shop data kabhi delete nahi hota — heal sirf process/port hai.

const STARTUP_ATTEMPTS = [
  { waitMs: 75_000, label: "first start" },
  { waitMs: 60_000, label: "heal relaunch 1" },
  { waitMs: 60_000, label: "heal relaunch 2" },
];

function shouldHeal(attemptIndex) {
  return attemptIndex < STARTUP_ATTEMPTS.length - 1;
}

function startupReason({ attempt, label, launcherAlive, appPortOpen, dbPortOpen, printerPortOpen, lastStatus }) {
  return [
    `Startup heal: attempt ${attempt + 1} (${label}) did not open the POS.`,
    `launcher=${launcherAlive ? "running" : "exited"}`,
    `appPort=${appPortOpen ? "open" : "closed"}`,
    `dbPort=${dbPortOpen ? "open" : "closed"}`,
    `printerPort=${printerPortOpen ? "open" : "closed"}`,
    lastStatus ? `lastHttp=${lastStatus}` : "lastHttp=none",
    "Shop data is safe; restarting only the POS processes.",
  ].join(" ");
}

// Launcher progress kar raha ho (startup-status.json fresh hai,
// migrations/database phase chal raha hai) to use beech mein kill
// kar ke heal karna hi 5-minute loop banata tha: database band,
// migration rollback, phir shuru se. Progress fresh ho to wait
// barhao, hard cap 5 minute — us ke baad heal.
function shouldExtendStartup({ elapsedMs, timeoutMs, launcherAlive, statusAgeMs }) {
  if (!launcherAlive) return false;
  if (elapsedMs <= timeoutMs) return false;
  if (elapsedMs >= 300_000) return false;
  return Number.isFinite(statusAgeMs) && statusAgeMs < 45_000;
}

module.exports = { STARTUP_ATTEMPTS, shouldHeal, startupReason, shouldExtendStartup };
