// Main startup watchdog plan (owner Dec 16: update ke baad app
// auto open nahi, "Starting database" par atka, phir "POS could
// not start / taking too long"). Splash par hamesha ke liye nahi
// rukna: bounded wait, wajah log, stale process/database saaf
// band kar ke relaunch, phir bhi na khule to Retry screen.
// Shop data kabhi delete nahi hota — heal sirf process/port hai.

// Pehla wait lamba (owner Dec 18 video: 74s par heal, phir 2s
// par atka): update ke baad pehli boot par antivirus scan +
// seed heal + Next cold start slow PC par 75s se zyada le sakta
// hai. 75s par heal healthy database band kar deta tha, WAL
// recovery se agli start aur slow — loop amplifier. Ab pehli
// boot ko poora mauqa, heal sirf asal atakne par.
const STARTUP_ATTEMPTS = [
  { waitMs: 120_000, label: "first start" },
  { waitMs: 75_000, label: "heal relaunch 1" },
  { waitMs: 75_000, label: "heal relaunch 2" },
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
  // Status 45s se purana honay ka matlab stuck nahi: launcher
  // ke spawnSync kaam (pg_ctl, initdb, runtime copy) heartbeat
  // timer ko rok dete hain, status wahi purana reh jata hai jab
  // ke kaam asal mein chal raha hota hai. 120s tak launcher
  // zinda ho to progress mana jayega; us se zyada purana status
  // asal atakna hai, tab heal.
  return Number.isFinite(statusAgeMs) && statusAgeMs < 120_000;
}

// Heal mein healthy database kabhi band nahi (owner Dec 18
// 74s loop): database jawab de rahi ho to sirf launcher/Next
// restart hota hai, database chalti rehti hai — WAL recovery
// dobara nahi, agli start fast. Database jawab na de (wedged /
// recovery atki) tabhi saaf stop + fresh start.
function healPlan({ dbAnswering }) {
  return { stopDatabase: !dbAnswering, restartLauncher: true };
}

// Fast open (owner Dec 21, 58s): POS app ab database ke saath
// parallel load hoti hai, health jawab database ready honay se
// pehle bhi aa sakta hai. Window tabhi khule jab launcher
// database+seed complete karke "POS ready to open" likhe —
// login aadhi-tayyar database par kabhi nahi. Status purana
// (pichli run ka) ho to ready nahi mana jayega.
function launcherReadyToOpen(status, bootStartedAt) {
  if (!status || typeof status.msg !== "string") return false;
  if (!/POS ready to open|Open the POS in the browser/.test(status.msg)) return false;
  const at = Number(status.at || 0);
  return Number.isFinite(at) && at >= Number(bootStartedAt || 0) - 10_000;
}

module.exports = { STARTUP_ATTEMPTS, shouldHeal, startupReason, shouldExtendStartup, healPlan, launcherReadyToOpen };
