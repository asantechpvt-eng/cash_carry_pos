// Cash & Carry Offline POS — Windows .exe (owner Dec 15, 2026) and
// Linux AppImage/.deb (owner Dec 17, 2026: "linux mn agr krni ho ye
// app install to kya koi tarika h ? okk bna k do"). One installed
// app starts everything on the counter PC: the local PostgreSQL
// database (bundled, data in %APPDATA%\CashCarryOfflinePOS on
// Windows / ~/.config/CashCarryOfflinePOS on Linux — updates never
// delete it), the embedded printer service (POS-80 raw printing
// inside this app, no separate printer app) and the POS itself.
// No internet is needed to sell. Main/counter, discovery, sync and
// connected-systems are the same on both platforms; a Windows main
// and Linux counters (or the reverse) work in one shop.

const { app, BrowserWindow, WebContentsView, dialog, shell, Menu, ipcMain, safeStorage, Tray, nativeImage, powerMonitor, screen, session } = require("electron");
const dgram = require("node:dgram");
const os = require("node:os");
const {
  DISCOVERY_PORT, encodeMainReply, decodeMainReply,
  encodeDiscoverRequest, decodeDiscoverRequest,
  broadcastTargets, unicastTargets, chooseReplyHost, localIpv4Addresses,
} = require("./discovery.cjs");
const firewall = require("./firewall.cjs");
const { ensureAutoLaunch, ensureWindowsShortcuts } = require("./startup.cjs");
const {
  parseAccessStore, isBlocked, setAccess, buildSystemsList,
  recordBlockedAddress, isAddressBlocked,
} = require("./connected-systems.cjs");
const { createCounterGate, INTERNAL_APP_PORT } = require("./counter-gate.cjs");
const {
  roleConfigFor, resetRoleConfig,
  DEVICE_IDENTITY_FILE_NAME, deviceIdentityFor, mergeDeviceIdentity,
} = require("./role-config.cjs");
const {
  FEED_UPDATE_RECHECK_MS, createLoopGeneration,
  isLanUpdateSafeMoment, sweepDue, shouldShowMainOffPopup,
  shouldProbeLastKnownMain,
} = require("./counter-loop.cjs");
const { STARTUP_ATTEMPTS, shouldHeal, startupReason, shouldExtendStartup, healPlan, launcherReadyToOpen } = require("./startup-heal.cjs");
const { randomUUID } = require("node:crypto");
const { evaluateLicense, verifyLicenseKey, machineCodeFrom, inheritedLicenseStatus } = require("./license.cjs");
const { GPU_FLAG_FILE, bootFlagPlan, decideGpuMode, nextBlankStreak, shouldFallbackToSoftware } = require("./gpu-mode.cjs");
const { SYNC_SERVER_FILE, normalizeSyncServerUrl, planSyncServerChange, pickRegisteredServerUrl, isRetiredSyncServerUrl, planRetiredSyncCleanup, firstSyncPendingLive } = require("./sync-server.cjs");
const { BUSY_CURSOR_CSS, busyCursorSuppressed } = require("./cursor-mode.cjs");
const { WATCH_POLL_MS, WATCH_DEBOUNCE_MS, pendingChanged, watcherGateOpen, deltaDue } = require("./sync-watcher.cjs");
const { planSyncProbe, resolveSyncConnected, probeCacheFresh, classifySyncPing, syncDisconnectReason } = require("./sync-connection.cjs");
const { ARROW_VALUE, BUSY_SLOTS, WATCHDOG_INTERVAL_MS, cursorSchemePlan, regAddArgs, regQueryArgs, parseRegValue, cursorReloadArgs, schemeApplied, schemeNeedsApply } = require("./cursor-scheme.cjs");
const { REASSERT_INTERVAL_MS, cursorReassertPoint } = require("./cursor-guard.cjs");
const { tasklistShowsPos, runCapture, delay } = require("./process-run.cjs");
const { pickMainReady } = require("./main-ready.cjs");
const { createTabs, addTab, switchTab, setTabUserName, requestCloseTab, partitionFor, quitReleasePlan } = require("./tabs.cjs");
const { PRIMARY_TAB_ID, tabBarModel } = require("./tabs.cjs");
const { computeTabLayout, tabBarHtml, tabHandleHtml } = require("./tab-bar-layout.cjs");
const {
  LAN_UPDATE_PORT, compareVersions, storeUpdatePackage, servablePackage,
  createLanUpdateServer, checkLanUpdate, downloadLanUpdate,
  ensureMainUpdatePackage, buildUpdateHelperCmd, buildHiddenHelperVbs, buildUpdateHelperSh,
  updateMarkerAction,
} = require("./lan-update.cjs");
const IS_LINUX = process.platform === "linux";
const IS_WINDOWS = process.platform === "win32";
// AppImage asal file $APPIMAGE hai; .deb install mein ye nahi hota
// aur silent self-update mumkin nahi (dpkg ko admin chahye) — deb
// par Update naya package download link se hoga, AppImage par
// Windows ki tarah khud silent update + reopen.
const APPIMAGE_PATH = IS_LINUX ? (process.env.APPIMAGE || null) : null;
if (IS_LINUX) {
  // Ubuntu 24.04 AppImage par Chromium sandbox aksar start hi nahi
  // honay deta (user-namespace restriction) — POS local app hai,
  // page sirf apne hi server se aati hai.
  app.commandLine.appendSwitch("no-sandbox");
}
const { pathToFileURL } = require("node:url");
let autoUpdater = null;
try { ({ autoUpdater } = require("electron-updater")); } catch { /* dev run */ }
const VERSION = app.getVersion();
const { spawn, spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, appendFileSync, readFileSync, writeFileSync, statSync, renameSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const http = require("node:http");

const APP_PORT = 3100;
const PG_PORT = 55432;
function activePgPort() { try { const n = Number(readFileSync(join(DATA_DIR, "pg-port.txt"), "utf8").trim()); return Number.isInteger(n) && n > 0 ? n : PG_PORT; } catch { return PG_PORT; } }
const PRINTER_PORT = 8080;
const APP_ICON = join(__dirname, "build", "icon.png");

// resources/ in the installed app; offline/dist/<platform>-stage
// in the repo (dev run).
const RES = app.isPackaged
  ? process.resourcesPath
  : join(__dirname, "..", "..", "offline", "dist",
      IS_LINUX ? "linux-stage" : "win-stage", "resources");
// Bundled database programs; Linux par bundle na ho to launcher
// system PostgreSQL (/usr/lib/postgresql) khud dhoondh leta hai,
// is liye OFFLINE_PG_BIN sirf tab do jab bundle asal mein mojood ho.
function pgBinDir() {
  const bundled = join(RES, "pgsql", "bin");
  const probe = join(bundled, IS_WINDOWS ? "initdb.exe" : "initdb");
  return existsSync(probe) ? bundled : null;
}
function pgCtlPath() {
  const suffix = IS_WINDOWS ? ".exe" : "";
  const runtime = join(DATA_DIR, "runtime", "pgsql", "bin", `pg_ctl${suffix}`);
  if (existsSync(runtime)) return runtime;
  const bundled = join(RES, "pgsql", "bin", `pg_ctl${suffix}`);
  return existsSync(bundled) ? bundled : null;
}
// Process tree band karna: Windows taskkill /T; Linux launcher apne
// process group mein chalta hai (detached), poora group SIGTERM phir
// SIGKILL — warna stale Next/database port pakde rehte hain aur heal
// loop banta hai. PID reuse par doosra program kabhi band nahi:
// pehle /proc cmdline se pehchan.
function linuxPidIsOurs(pid) {
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return /launcher\.mjs|CashCarry|Cash & Carry|offline-pos/i.test(cmd);
  } catch { return false; }
}
function killProcessTree(pid, { verifyIdentity = false } = {}) {
  if (!pid || pid === process.pid) return false;
  if (IS_WINDOWS) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true, timeout: 15_000,
    });
    return true;
  }
  try { process.kill(pid, 0); } catch { return false; }
  if (verifyIdentity && !linuxPidIsOurs(pid)) {
    log(`Stale launcher pid ${pid} now belongs to another program; not stopping it.`);
    return false;
  }
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    try { process.kill(-pid, signal); } catch {
      try { process.kill(pid, signal); } catch { /* already gone */ }
    }
    if (signal === "SIGTERM") {
      const until = Date.now() + 3_000;
      while (Date.now() < until) {
        try { process.kill(pid, 0); } catch { return true; }
        spawnSync("sleep", ["0.2"], { timeout: 1_000 });
      }
    }
  }
  return true;
}

// Stop only the launcher supervisor, never its whole tree, when
// the database is healthy. Windows taskkill /T also killed the
// PostgreSQL child, forcing WAL recovery on the next start and
// turning a short heal into minutes of "Starting database".
function killLauncherOnly(pid) {
  if (!pid || pid === process.pid) return false;
  if (IS_WINDOWS) {
    spawnSync("taskkill", ["/PID", String(pid), "/F"], {
      windowsHide: true, timeout: 15_000,
    });
    return true;
  }
  try { process.kill(pid, "SIGTERM"); return true; }
  catch { return false; }
}

// Async wale kill helpers (cold-start ki jad wala fix, owner
// Dec 24): upar wale sync versions sirf app BAND honay
// (stopAll/quit) par chalte hain jahan UI thread block hona
// be-maani hai. Boot/heal ke raste par yehi kaam async spawn
// se hota hai — spawnSync wahan main process ko seconds tak
// freeze kar deta tha, window jawab nahi deti thi aur
// Windows busy (loading) circle dikhata tha. Kaam bilkul
// wahi hai: pehchan verify, phir kill; sirf intezaar async
// hai taake window hamesha responsive rahe.
async function killProcessTreeAsync(pid, { verifyIdentity = false } = {}) {
  if (!pid || pid === process.pid) return false;
  if (IS_WINDOWS) {
    await runCommand("taskkill", ["/PID", String(pid), "/T", "/F"], 15_000);
    return true;
  }
  try { process.kill(pid, 0); } catch { return false; }
  if (verifyIdentity && !linuxPidIsOurs(pid)) {
    log(`Stale launcher pid ${pid} now belongs to another program; not stopping it.`);
    return false;
  }
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    try { process.kill(-pid, signal); } catch {
      try { process.kill(pid, signal); } catch { /* already gone */ }
    }
    if (signal === "SIGTERM") {
      const until = Date.now() + 3_000;
      while (Date.now() < until) {
        try { process.kill(pid, 0); } catch { return true; }
        await delay(200);
      }
    }
  }
  return true;
}

async function killLauncherOnlyAsync(pid) {
  if (!pid || pid === process.pid) return false;
  if (IS_WINDOWS) {
    await runCommand("taskkill", ["/PID", String(pid), "/F"], 15_000);
    return true;
  }
  try { process.kill(pid, "SIGTERM"); return true; }
  catch { return false; }
}

// Windows par pid ki pehchan async: tasklist spawnSync se
// main process rukta tha (slow PC par 4s tak) — ab
// runCapture (async spawn) se wahi CSV pehchan, baghair
// freeze ke.
async function pidBelongsToPosAsync(pid) {
  const check = await runCapture("tasklist",
    ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { timeoutMs: 4_000 });
  return tasklistShowsPos(check.stdout);
}

const DATA_DIR = join(app.getPath("appData"), "CashCarryOfflinePOS");
const LOG_FILE = join(DATA_DIR, "offline-pos.log");

// Rendering mode for this boot (gpu-mode.cjs): decided at the
// bottom of this file, before the app is ready. The renderer
// recovery below reads it to fall back to software rendering
// (once, persisted) if a GPU PC ever paints a blank/black page.
let gpuModeState = "gpu";
let gpuFellBackThisBoot = false;

let launcher = null;
let counterPrinter = null;
let mainWindow = null;
let quitting = false;
// No role until one is read/chosen: setup state must never look
// like "main" to sync/menu/connected-systems logic (audit
// Dec 18 — stale currentRole after a role reset).
let currentRole = null;
// True once the owner account is logged in on this (main) computer.
// Counters stay on the "Main server is off" screen until then.
let ownerReady = false;
let discoverySockets = new Map(); // address -> socket, har adapter
let transitioning = false; // window closing for retry/role change, not quit
let syncRunning = false;
let counterRetryNow = null; // set while the counter screen is up
let counterSetManualMain = null;
// Counter check loop ownership (audit Dec 18): exactly one loop
// may live. Role reset / re-boot cancels the old timer and bumps
// the generation, so a stale loop can never act on the new
// setup/main window and loops never accumulate.
let counterLoopTimer = null;
const counterLoopGeneration = createLoopGeneration();
function stopCounterLoop() {
  counterLoopGeneration.cancel();
  if (counterLoopTimer) {
    clearInterval(counterLoopTimer);
    counterLoopTimer = null;
  }
  counterRetryNow = null;
  counterSetManualMain = null;
}
let counterConnectedHost = null;
let counterSavedMainIp = null;
// Account signed in on THIS counter (owner Dec 19), probed from
// the counter window's own /api/me and carried in the discovery
// heartbeat so Connected Systems on the main computer shows the
// login state, not only "computer on network". null = unknown.
let counterAccountState = null;
let counterAccountProbedAt = 0;
// Main computer par signed-in owner ka naam + username ID
// (owner Dec 19: Connected Systems mein Owner 3 (owner3) likha aaye).
let mainAccountState = null;
let bootingMain = false; // startup watchdog owns launcher exits
let healingStartup = false;
let tray = null;
const BOOT_STARTED_AT = Date.now();
// Connected systems (owner Dec 17): har counter ki live sighting
// (discovery check har chand second) + owner ka disconnect faisla
// main computer par saved, taake dono restart ke baad bhi rahe.
let seenCounters = new Map(); // key -> {hostname,address,version,lastSeenAt}
const COUNTER_ACCESS_FILE = () => join(DATA_DIR, "counter-access.json");
function readCounterAccess() {
  try { return parseAccessStore(readFileSync(COUNTER_ACCESS_FILE(), "utf8")); }
  catch { return parseAccessStore(null); }
}
function writeCounterAccess(store) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(COUNTER_ACCESS_FILE(), JSON.stringify(store, null, 2));
}
function connectedSystemsNow() {
  let registry = { counters: {} };
  try {
    registry = JSON.parse(readFileSync(join(DATA_DIR, "Counters", "registry.json"), "utf8"));
  } catch { /* no counter seen yet */ }
  return {
    role: currentRole,
    main: currentRole === "main" ? {
      name: "Main Computer",
      hostname: os.hostname(),
      address: localIpv4Addresses(os.networkInterfaces())[0] || null,
      version: VERSION,
      ownerReady,
      accountName: mainAccountState?.name ?? null,
      accountUsername: mainAccountState?.username ?? null,
    } : null,
    systems: buildSystemsList({
      registry, seen: seenCounters, access: readCounterAccess(),
    }),
  };
}

// Server-side disconnect enforcement: the POS app listens on
// loopback only (INTERNAL_APP_PORT); counters reach it through
// the gate on APP_PORT, which refuses a disconnected counter on
// every request except heartbeat. The access file is re-read
// when it changes, so Connect/Disconnect applies immediately
// and survives restarts of both computers.
let counterGate = null;
let accessCache = { mtimeMs: -1, store: parseAccessStore(null), registry: { counters: {} } };
function counterAddressBlocked(address) {
  try {
    const accessFile = COUNTER_ACCESS_FILE();
    const registryFile = join(DATA_DIR, "Counters", "registry.json");
    const mtimeMs = Math.max(
      statSync(accessFile).mtimeMs,
      (() => { try { return statSync(registryFile).mtimeMs; } catch { return 0; } })(),
    );
    if (mtimeMs !== accessCache.mtimeMs) {
      let registry = { counters: {} };
      try { registry = JSON.parse(readFileSync(registryFile, "utf8")); } catch { /* none yet */ }
      accessCache = { mtimeMs, store: readCounterAccess(), registry };
    }
  } catch {
    accessCache = { mtimeMs: -1, store: readCounterAccess(), registry: { counters: {} } };
  }
  return isAddressBlocked(accessCache.store, accessCache.registry, address);
}
function startCounterGate() {
  if (counterGate) return;
  counterGate = createCounterGate({
    targetPort: INTERNAL_APP_PORT,
    isBlockedAddress: counterAddressBlocked,
    log,
  });
  counterGate.on("error", () => {
    // Port held by a previous version still serving directly:
    // keep retrying so enforcement starts the moment it exits
    // (the startup heal removes it on version mismatch).
    counterGate = null;
    setTimeout(startCounterGate, 5_000).unref?.();
  });
  counterGate.listen(APP_PORT, "0.0.0.0", () => {
    log(`Counter gate open on port ${APP_PORT}; disconnected counters are refused by the main computer.`);
  });
}

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(LOG_FILE, line);
  } catch { /* log is best-effort */ }
  console.log(msg);
}

// Instant open (owner Dec 17: KKR app foran open hoti thi, ye
// nahi): window band karne par POS/database peeche warm rehte
// hain (tray), dobara icon click par window foran khulti hai —
// 70s Starting database dobara nahi. Asal band POS > Exit se.
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  return true;
}
// Tray / shortcut reopen (audit Dec 18): window destroyed ho to
// tray click dead tha — app tray mein hai lekin khulti nahi.
// Shortcut ki tarah: window na mile to boot karo, app kabhi
// gaib nahi hogi.
function openPosWindow() {
  if (quitting) return;
  if (!showMainWindow()) boot().catch((e) => log(`Reopen: ${e.message}`));
}
function installTray() {
  if (tray) return true;
  try {
    const icon = nativeImage.createFromPath(APP_ICON);
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
    tray.setToolTip("Cash & Carry Offline POS — running. Click to open.");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open POS", click: () => openPosWindow() },
      { type: "separator" },
      { label: "Exit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("click", () => openPosWindow());
    return true;
  } catch (e) {
    // Linux GNOME par tray na ho to window hide karna POS ko gaib
    // kar deta hai — phir close asal close/minimize hoga.
    log(`Tray setup: ${e.message}`);
    tray = null;
    return false;
  }
}
function keepWarmOnClose(win) {
  win.on("close", (event) => {
    if (quitting || transitioning) return;
    if (!installTray()) {
      // Tray nahi bana (Linux desktop): window chhupana nahi, sirf
      // minimize — server warm rahega aur window wapas mil jayegi.
      event.preventDefault();
      win.minimize();
      log("POS window minimized (no system tray on this desktop); shop server stays warm. POS > Exit stops it fully.");
      return;
    }
    event.preventDefault();
    win.hide();
    log("POS window closed; shop server stays warm in the tray for instant reopen. POS > Exit stops it fully.");
  });
}

// Renderer recovery (owner Dec 17: counter update ke baad black
// screen atak, app khule): crash/hang/blank page par window kabhi
// black nahi rehti — reason log, recovery screen, auto reopen.
function showWhenReady(win, maximize = false) {
  let shown = false;
  const show = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (maximize) win.maximize();
    win.show();
    win.focus();
  };
  win.once("ready-to-show", show);
  setTimeout(show, 4_000);
}
function installRendererRecovery(win, label, recover) {
  // Busy-cursor suppression (owner Dec 24, cursor-mode.cjs):
  // Chromium apni taraf se renderer ke busy lamhon mein window
  // ka cursor wait/progress par set kar deta hai — wahi circle
  // jo v1.1.153 mein bhi owner PC par aata raha, halanke app ke
  // code mein cursor: wait kahin hai hi nahi. Shell har window
  // ke har load par suppression CSS inject karta hai taake POS
  // ki kisi screen (web app, splash, disconnected, setup —
  // data-URL wali bhi) par busy cursor kabhi show hi na ho.
  // Web app ki globals.css mein bhi yahi rule hai; ye injection
  // cached CSS aur shell screens ka rasta bhi band karta hai.
  if (busyCursorSuppressed()) {
    const applyBusyCursorSuppression = () => {
      if (win.isDestroyed()) return;
      win.webContents.insertCSS(BUSY_CURSOR_CSS).catch(() => {});
    };
    win.webContents.on("dom-ready", applyBusyCursorSuppression);
    win.webContents.on("did-finish-load", applyBusyCursorSuppression);
    // In-app cursor guard (cursor-guard.cjs, owner Dec 24
    // long-term hukm — koi system setting nahi badalti): OS ka
    // busy circle Chromium window par atak jata hai aur sirf
    // mouse-move par dobara compute hota hai. Guard focused
    // window par current position par hi mouseMove reassert
    // bhejta hai — pointer hilta nahi, Chromium CSS wala
    // cursor (default/pointer/text) dobara laga deta hai aur
    // circle khatam ho jata hai. Freeze safety: sirf halki
    // Electron API calls, koi sync IO nahi, interval unref'd
    // hai aur window band honay par clear ho jata hai; har
    // call try/catch mein hai — guard kabhi screen nahi rok
    // sakta.
    const reassertCursor = () => {
      try {
        if (win.isDestroyed() || !win.isVisible() || !win.isFocused() || win.isMinimized()) return;
        const point = cursorReassertPoint({
          cursor: screen.getCursorScreenPoint(),
          bounds: win.getBounds(),
          focused: true,
          minimized: false,
          visible: true,
        });
        if (point) win.webContents.sendInputEvent({ type: "mouseMove", x: point.x, y: point.y });
      } catch { /* cursor guard best effort — kabhi boot/flow nahi rokta */ }
    };
    win.webContents.on("did-finish-load", reassertCursor);
    win.on("focus", reassertCursor);
    const cursorGuardTimer = setInterval(reassertCursor, REASSERT_INTERVAL_MS);
    if (cursorGuardTimer.unref) cursorGuardTimer.unref();
    win.once("closed", () => clearInterval(cursorGuardTimer));
  }
  let recoveries = 0;
  // Confirmed-blank streak for the GPU fallback (gpu-mode.cjs):
  // only paint probes whose JS actually ran and found an empty
  // page grow it; a probe that times out on a busy renderer is
  // "unknown" and must never flag a healthy PC as blank.
  let blankStreak = 0;
  let recovering = false;
  let unresponsiveTimer = null;
  const doRecover = async (reason) => {
    if (recovering || win.isDestroyed() || quitting) return;
    // GPU safety net (mouse busy circle Dec 23): a blank/black
    // page is the failure software rendering exists for. On a GPU
    // boot, persist the software flag and reopen once in software
    // mode instead of reloading the same broken GPU page. The
    // flag is one-shot: the relaunch boot applies it and clears
    // it (bootFlagPlan), so this can never loop and software
    // rendering can never become a PC's permanent state.
    if (shouldFallbackToSoftware({ reason, mode: gpuModeState, alreadyFellBack: gpuFellBackThisBoot, blankStreak })) {
      gpuFellBackThisBoot = true;
      try {
        mkdirSync(DATA_DIR, { recursive: true });
        writeFileSync(
          join(DATA_DIR, GPU_FLAG_FILE),
          JSON.stringify({ software: true, version: VERSION, at: new Date().toISOString(), reason: String(reason) }),
        );
      } catch { /* the relaunch still tries software mode next boot via the env-free default path */ }
      log(`${label} blank/black page on GPU rendering (${reason}); switching this PC to software rendering and reopening. Shop data is safe.`);
      try { app.relaunch(); } catch { /* best effort */ }
      quitting = true;
      app.exit(0);
      return;
    }
    if (recoveries >= 5) {
      // Retry screen nahi: poora boot heal kar ke khud khulega.
      log(`${label} renderer recovery limit reached (${reason}); auto heal reopen.`);
      recoveries = 0;
      scheduleAutoHeal(`${label} renderer recovery limit: ${reason}`);
      return;
    }
    recovering = true;
    recoveries += 1;
    log(`${label} renderer recovery ${recoveries}: ${reason}. Reopening automatically; shop data is safe.`);
    try {
      win.setBackgroundColor("#2b0a0a");
      if (!win.isVisible()) win.show();
      await recover();
    } catch (e) {
      log(`${label} renderer recovery failed: ${e.message}`);
    } finally {
      recovering = false;
    }
  };
  win.webContents.on("render-process-gone", (_event, details) => {
    void doRecover(`renderer gone (${details?.reason || "unknown"}, exit ${details?.exitCode ?? "?"})`);
  });
  win.webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = aborted by a newer navigation
    void doRecover(`page failed to load (${code} ${description}) ${url || ""}`);
  });
  win.on("unresponsive", () => {
    log(`${label} window unresponsive; waiting 10 seconds before recovery.`);
    clearTimeout(unresponsiveTimer);
    unresponsiveTimer = setTimeout(() => void doRecover("window stayed unresponsive"), 10_000);
  });
  win.on("responsive", () => clearTimeout(unresponsiveTimer));
  // Paint probe, four-state (mouse busy circle Dec 23, v1.1.150;
  // "error" split out Dec 23, v1.1.152 par bhi circle):
  // "painted" = the JS ran and the page has visible content;
  // "blank" = the JS ran and the page is genuinely EMPTY;
  // "error" = the JS ran and the page painted an error message
  // (server warm-up/hiccup — GPU fine, never a GPU blank);
  // "unknown" = the JS did not answer in time or errored — the
  // renderer was busy, NOT blank. The old probe collapsed
  // "unknown" (and "error") into "blank", so one busy moment on
  // a GPU PC wrote the permanent software-rendering flag (CPU
  // painting = the busy circle itself). Unknown and error now
  // change nothing in the blank streak at all; error pages still
  // recover through doRecover, just never via the GPU fallback.
  const paintProbe = async () => {
    const outcome = await Promise.race([
      win.webContents.executeJavaScript(
        // Lightweight paint probe (owner Dec 23 mouse busy circle):
        // the old probe scanned EVERY element with getComputedStyle
        // + getBoundingClientRect every 15s, forcing full layout on
        // big screens (Dashboard/till) and keeping the window busy.
        // Four outcomes (mouse circle v1.1.152 par bhi): "painted" =
        // visible content; "blank" = the page is genuinely EMPTY
        // (no text, no children — the one real GPU failure);
        // "error" = the page PAINTED an error message ("couldn't
        // load / server error") — the GPU demonstrably worked, the
        // local server was still warming up or hiccuped. An error
        // page must NEVER count as a GPU blank: during the slow
        // database warm-up at boot the window can show that error
        // text three loads in a row, and the old probe folded it
        // into "blank", wrote the software-rendering flag for the
        // CURRENT version and put a healthy PC back on CPU
        // painting — the busy circle again, now version-gated IN.
        "(()=>{const b=document.body;if(!b)return 'blank';const text=(b.innerText||'').trim();if(/couldn't load|server error|application error/i.test(text))return 'error';return text.length>0&&b.childElementCount>0?'painted':'blank'})()",
        true,
      ).then((value) => ({ settled: true, value })).catch(() => ({ settled: false })),
      new Promise((resolve) => setTimeout(() => resolve({ settled: false }), 3_000)),
    ]);
    if (!outcome.settled) return "unknown";
    return outcome.value === "painted" || outcome.value === "blank" || outcome.value === "error"
      ? outcome.value
      : "unknown";
  };
  win.webContents.on("did-finish-load", () => {
    const url = win.webContents.getURL();
    setTimeout(async () => {
      if (win.isDestroyed() || recovering || win.webContents.getURL() !== url) return;
      const probe = await paintProbe();
      blankStreak = nextBlankStreak(blankStreak, probe);
      if (probe === "blank") void doRecover(`blank/black page at ${url}`);
      else if (probe === "error") void doRecover(`error page at ${url}`);
      else if (probe === "painted") recoveries = 0;
    }, 1_500);
  });
  const paintTimer = setInterval(async () => {
    if (win.isDestroyed() || recovering || quitting) return;
    const url = win.webContents.getURL();
    if (!url.startsWith("http")) return;
    const probe = await paintProbe();
    blankStreak = nextBlankStreak(blankStreak, probe);
    if (probe === "blank") void doRecover(`blank/black page during use at ${url}`);
    else if (probe === "error") void doRecover(`error page during use at ${url}`);
  }, 60_000);
  if (paintTimer.unref) paintTimer.unref();
  win.once("closed", () => clearInterval(paintTimer));
}

const LAUNCHER_PID_FILE = join(DATA_DIR, "launcher.pid");
// Version marker (owner Dec 16 update loop): install se pehle
// pending-update.json likho; nayi version khulay to marker saaf +
// "Update complete" log. Purani version dobara khulay (install
// fail) to 30 minute tak wahi update dobara nahi — app normal
// khulegi, band loop khatam.
const UPDATE_MARKER_FILE = join(DATA_DIR, "pending-update.json");
function writeUpdateMarker(version) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    const prev = readUpdateMarker();
    const attempts = prev?.version === version ? Number(prev.attempts || 1) + 1 : 1;
    writeFileSync(UPDATE_MARKER_FILE, JSON.stringify({ version, at: Date.now(), attempts }));
  } catch { /* best effort */ }
}
function readUpdateMarker() {
  try { return JSON.parse(readFileSync(UPDATE_MARKER_FILE, "utf8")); }
  catch { return null; }
}
function settleUpdateMarkerOnBoot() {
  const marker = readUpdateMarker();
  if (updateMarkerAction({ marker, version: VERSION }) === "complete") {
    try { rmSync(UPDATE_MARKER_FILE, { force: true }); } catch { /* best effort */ }
    log(`Update complete: now running v${VERSION}.`);
  }
}
function rotateLog() {
  try {
    if (statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      renameSync(LOG_FILE, LOG_FILE + ".old");
    }
  } catch { /* no log yet */ }
}
// A crashed/force-closed previous run can leave its launcher + POS
// app + database running in the background eating CPU/RAM, and the
// next start then fights them for the ports (owner Dec 15: system
// slow, duplicate processes). Kill exactly the recorded stale tree.
async function killRecordedApp() {
  let pid = 0;
  try { pid = Number(readFileSync(join(DATA_DIR, "app.pid"), "utf8").trim()); } catch { return; }
  if (!pid || pid === process.pid) return;
  try { process.kill(pid, 0); } catch { return; }
  if (IS_WINDOWS) {
    // Pehchan async tasklist se (process-run.cjs): spawnSync
    // wala purana rasta cold start par main process ko 4s
    // tak freeze kar deta tha — wahi freeze Windows ko busy
    // circle dikhane par majboor karta tha (jad wala fix).
    if (!(await pidBelongsToPosAsync(pid))) return;
  }
  log(`Stopping stale POS app process (pid ${pid}); database stays running.`);
  await killProcessTreeAsync(pid, { verifyIdentity: IS_LINUX });
  try { rmSync(join(DATA_DIR, "app.pid"), { force: true }); } catch { /* best effort */ }
}
async function killStaleLauncher({ preserveDatabase = false } = {}) {
  let pid = 0;
  try { pid = Number(readFileSync(LAUNCHER_PID_FILE, "utf8").trim()); } catch { return; }
  if (!pid || pid === process.pid) return;
  try { process.kill(pid, 0); } catch { return; } // not alive
  if (process.platform === "win32") {
    // PowerShell + CIM query slow PC par 10-30 second le leta tha
    // aur splash "Starting database" par atka lagta tha (owner
    // Dec 17, 70s). tasklist wahi pehchan (image name) foran deta
    // hai; pid reuse par doosra program kabhi band nahi hoga.
    // Pehchan ab ASYNC hai (process-run.cjs): spawnSync se main
    // process freeze hota tha aur Windows busy circle dikhata
    // tha — cold start ki asal jad yahi thi (Dec 24 jad fix).
    if (!(await pidBelongsToPosAsync(pid))) {
      log(`Stale launcher pid ${pid} now belongs to another program; not stopping it.`);
      try { rmSync(LAUNCHER_PID_FILE, { force: true }); } catch { /* best effort */ }
      return;
    }
  }
  if (preserveDatabase) {
    await killRecordedApp();
    log(`Stopping stale POS launcher only (pid ${pid}); healthy database stays running.`);
    await killLauncherOnlyAsync(pid);
  } else {
    log(`Stopping stale POS process tree from a previous run (pid ${pid}).`);
    await killProcessTreeAsync(pid, { verifyIdentity: IS_LINUX });
  }
  try { rmSync(LAUNCHER_PID_FILE, { force: true }); } catch { /* best effort */ }
}

function portOpen(port, timeoutMs = 800) {
  return new Promise((resolveProbe) => {
    const net = require("node:net");
    const sock = net.connect({ host: "127.0.0.1", port });
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => { sock.destroy(); resolveProbe(true); });
    sock.once("error", () => { sock.destroy(); resolveProbe(false); });
    sock.once("timeout", () => { sock.destroy(); resolveProbe(false); });
  });
}

function waitForApp(timeoutMs = 75_000, onProgress = null) {
  const started = Date.now();
  let lastStatus = null;
  let first500At = null;
  let settled = false;
  return new Promise((resolve, reject) => {
    const fail = (message) => {
      if (settled) return;
      settled = true;
      const err = new Error(message);
      err.lastStatus = lastStatus;
      reject(err);
    };
    const tryOnce = () => {
      if (settled) return;
      const elapsed = Date.now() - started;
      if (onProgress) onProgress(Math.round(elapsed / 1000));
      // Launcher mar gaya aur POS bhi nahi khula to 180s splash
      // par atka nahi rehna — foran heal/relaunch.
      if (bootingMain && !launcher && elapsed > 3000) {
        return fail("POS launcher exited before the app opened.");
      }
      if (elapsed > timeoutMs) {
        // Progress fresh hai to launcher ko kill mat karo —
        // migrations beech mein rukne se har dafa shuru se hoti
        // theen aur total 5 minute lag jata tha.
        let statusAgeMs = Infinity;
        try {
          const st = JSON.parse(readFileSync(join(DATA_DIR, "startup-status.json"), "utf8"));
          statusAgeMs = Date.now() - Number(st.at || 0);
        } catch { /* no status yet */ }
        if (shouldExtendStartup({ elapsedMs: elapsed, timeoutMs, launcherAlive: !!launcher, statusAgeMs })) {
          setTimeout(tryOnce, 500);
          return;
        }
        return fail(`POS app did not open within ${Math.round(timeoutMs / 1000)} seconds.`);
      }
      // Owner Dec 19 (foran khule): health jawab aate hi window
      // khule — lamba request timeout + 500ms poll ready POS ko
      // bhi seconds late dikhata tha. 1.5s timeout, 250ms poll;
      // server compile ho raha ho to agli poll pakar leti hai.
      const req = http.get(
        { host: "127.0.0.1", port: INTERNAL_APP_PORT, path: "/api/health", timeout: 1500 },
        (res) => {
          lastStatus = res.statusCode;
          res.resume();
          if (res.statusCode && res.statusCode < 500) {
            // POS app database ke saath parallel load hoti hai:
            // health pehle aa jaye to bhi window database+seed
            // ready honay par hi khule (launcher status). 90s se
            // zyada kabhi splash par nahi rukna.
            if (launcher) {
              let ready = false;
              try {
                const st = JSON.parse(readFileSync(join(DATA_DIR, "startup-status.json"), "utf8"));
                ready = launcherReadyToOpen(st, BOOT_STARTED_AT);
              } catch { /* status abhi nahi */ }
              if (!ready) {
                setTimeout(tryOnce, 250);
                return;
              }
            }
            settled = true;
            return resolve();
          }
          // Server jawab de raha hai lekin page 500 hai: healthy
          // database ko heal mein band karna loop banata tha
          // (healing screen, phir Reload). 12s grace ke baad window
          // kholo — error screen khud dobara khulti hai.
          if (res.statusCode && res.statusCode >= 500) {
            if (!first500At) first500At = Date.now();
            if (Date.now() - first500At > 12_000) {
              log("POS server answering but page error; opening window for auto recovery instead of healing.");
              settled = true;
              return resolve();
            }
          }
          setTimeout(tryOnce, 250);
        },
      );
      req.on("error", () => setTimeout(tryOnce, 250));
      req.on("timeout", () => { req.destroy(); setTimeout(tryOnce, 250); });
    };
    tryOnce();
  });
}

function runCommand(cmd, args, timeoutMs = 20_000) {
  return new Promise((resolveRun) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      resolveRun(false);
    }, timeoutMs);
    child.on("error", () => { clearTimeout(timer); resolveRun(false); });
    child.on("exit", (code) => { clearTimeout(timer); resolveRun(code === 0); });
  });
}

function runCommandCode(cmd, args, timeoutMs = 20_000) {
  return new Promise((resolveRun) => {
    const child = spawn(cmd, args, { windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      resolveRun(null);
    }, timeoutMs);
    child.on("error", () => { clearTimeout(timer); resolveRun(null); });
    child.on("exit", (code) => { clearTimeout(timer); resolveRun(code); });
  });
}

async function healStartupProcesses(reason) {
  healingStartup = true;
  const [appPortOpen, dbPortOpen, printerPortOpen] = await Promise.all([
    portOpen(INTERNAL_APP_PORT), portOpen(activePgPort()), portOpen(PRINTER_PORT),
  ]);
  log(startupReason({
    attempt: reason.attempt,
    label: reason.label,
    launcherAlive: !!launcher,
    appPortOpen, dbPortOpen, printerPortOpen,
    lastStatus: reason.lastStatus,
  }));
  log(`Startup heal reason: ${reason.message}`);
  try {
    const tail = readFileSync(LOG_FILE, "utf8").split(/\r?\n/).filter(Boolean).slice(-8).join(" | ");
    if (tail) log(`Startup heal log tail: ${tail.slice(-1800)}`);
  } catch { /* no log yet */ }
  // Healthy database heal mein band nahi hogi (owner Dec 18
  // 74s loop): pg_isready jawab de to database chalti rehti
  // hai, sirf launcher/Next restart — WAL recovery dobara
  // nahi, relaunch fast. Jawab na de tabhi saaf stop.
  // pgdata/data kabhi delete nahi — heal sirf process/port hai.
  const pgCtl = pgCtlPath();
  const pgData = join(DATA_DIR, "data", "pgdata");
  let dbAnswering = false;
  if (pgCtl && dbPortOpen) {
    const pgIsReady = join(pgCtl, "..", IS_WINDOWS ? "pg_isready.exe" : "pg_isready");
    if (existsSync(pgIsReady)) {
      const readyCode = await runCommandCode(pgIsReady,
        ["-h", "127.0.0.1", "-p", String(activePgPort()), "-t", "5"], 8_000);
      // pg_isready: 0 ready, 1 starting/recovering, 2 no response.
      // Recovery must never be stopped and replayed again.
      dbAnswering = readyCode === 0 || readyCode === 1;
      if (readyCode === 1) {
        log("Database is recovering after shutdown; heal will not stop it. Shop data is safe.");
      }
    }
  }
  const plan = healPlan({ dbAnswering });
  log(dbAnswering
    ? "Database is healthy; heal keeps it running and restarts only the POS app."
    : "Database is not answering; heal restarts it cleanly. Shop data is safe.");
  if (plan.stopDatabase && pgCtl && existsSync(join(pgData, "PG_VERSION"))) {
    await runCommand(pgCtl, ["-D", pgData, "-m", "fast", "-w", "-t", "20", "stop"], 25_000);
    if (await portOpen(activePgPort())) {
      log("Database still answering after fast stop; using immediate stop. Shop data is safe.");
      await runCommand(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], 15_000);
    }
  }
  // Printer service stays up through a startup heal: it is
  // supervised separately and slips must keep printing.
  startCounterPrinter();
  if (launcher && launcher.pid) {
    if (plan.stopDatabase) await killProcessTreeAsync(launcher.pid);
    else {
      await killRecordedApp();
      await killLauncherOnlyAsync(launcher.pid);
    }
    launcher = null;
  }
  await killStaleLauncher({ preserveDatabase: !plan.stopDatabase });
  for (let i = 0; i < 30; i++) {
    const appBusy = await portOpen(INTERNAL_APP_PORT);
    const dbBusy = plan.stopDatabase ? await portOpen(activePgPort()) : false;
    if (!appBusy && !dbBusy) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  healingStartup = false;
  log("Startup heal complete; relaunching POS processes.");
}

// Owner Dec 17: "POS could not start Retry screen na aaye, app
// foran timeout heal." Timeout/fail par error+Retry screen kabhi
// nahi — app khud heal kar ke dobara khulti hai, splash par
// "healing" status ke saath. Backoff barhta hai taake kharab
// install par CPU loop na bane; data kabhi delete nahi hota.
let autoHealTimer = null;
let autoHealCycle = 0;
function scheduleAutoHeal(reason) {
  if (quitting || autoHealTimer) return;
  if (autoHealCycle >= 3) {
    log(`Auto heal stopped after 3 cycles: ${reason}. Shop data is safe; log file: ${LOG_FILE}`);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.executeJavaScript(
        "document.getElementById('status') && (document.getElementById('status').textContent = 'POS could not open after automatic healing. Shop data is safe. Please restart this computer once.')",
      ).catch(() => {});
      if (!mainWindow.isVisible()) mainWindow.show();
    }
    return;
  }
  autoHealCycle += 1;
  const delayMs = Math.min(30_000, 2_000 * autoHealCycle);
  log(`Auto heal cycle ${autoHealCycle} in ${delayMs}ms (no Retry screen): ${reason}`);
  autoHealTimer = setTimeout(async () => {
    autoHealTimer = null;
    try {
      transitioning = true;
      if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.close(); mainWindow = null; }
      transitioning = false;
      if (currentRole === "main") {
        await healStartupProcesses({
          attempt: autoHealCycle, label: "auto heal", message: String(reason),
        });
      }
      await boot();
    } catch (e) {
      transitioning = false;
      scheduleAutoHeal(e.message);
    }
  }, delayMs);
  if (autoHealTimer.unref) autoHealTimer.unref();
}

function startLauncher() {
  const launcherPath = join(RES, "offline", "launcher.mjs");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    OFFLINE_NODE: process.execPath,
    OFFLINE_DATA_DIR: join(DATA_DIR, "data"),
    OFFLINE_HOME_DIR: DATA_DIR,
    OFFLINE_ENV_FILE: join(DATA_DIR, ".env.local"),
    OFFLINE_SEED_DIR: DATA_DIR,
    ...(pgBinDir() ? { OFFLINE_PG_BIN: pgBinDir() } : {}),
    OFFLINE_APP_SERVER: join(RES, "app", "apps", "app", "server.js"),
    OFFLINE_APP_PORT: String(INTERNAL_APP_PORT),
    OFFLINE_APP_HOST: "127.0.0.1",
    OFFLINE_PG_PORT: String(activePgPort()),
    OFFLINE_PRINTER_PORT: String(PRINTER_PORT),
    // Printer service is supervised by this app itself (main +
    // counter), never by the launcher: a launcher heal/restart
    // must not take printing down with it (owner Dec 22).
    OFFLINE_PRINTER_EXTERNAL: "1",
    OFFLINE_VERSION: VERSION,
  };
  log(`Starting offline POS (resources: ${RES})`);
  mkdirSync(DATA_DIR, { recursive: true });
  launcher = spawn(process.execPath, [launcherPath], {
    // Install folder Linux par read-only hota hai (AppImage mount /
    // /opt) — kaam ki jagah hamesha data folder.
    cwd: DATA_DIR,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    // Linux: apna process group, taake heal/quit poora tree
    // (launcher + Next + database) ek saath band kar sake.
    detached: IS_LINUX,
  });
  try { writeFileSync(LAUNCHER_PID_FILE, String(launcher.pid)); } catch { /* best effort */ }
  launcher.stdout.on("data", (d) => log(String(d).trimEnd()));
  launcher.stderr.on("data", (d) => log(String(d).trimEnd()));
  launcher.on("exit", (code) => {
    log(`Launcher exited with code ${code}`);
    launcher = null;
    try { rmSync(LAUNCHER_PID_FILE, { force: true }); } catch { /* best effort */ }
    if (!quitting && !bootingMain && !healingStartup) {
      // Never dead-end on a dialog + quit (owner install crash):
      // show a professional screen with Retry. Shop data is safe.
      scheduleAutoHeal("launcher exited after opening");
    }
  });
}

// Embedded printer service (owner Dec 21-22, 2026: counter
// printer dead, then "printer abhi bhi band ho jata hai aksar",
// and "AsanPrinter.exe alag se na karni pare, wo isi Cash &
// Carry offline app mein fix ho"): the printer service lives
// INSIDE this app on EVERY computer (main + counters), started
// and supervised by the app itself — no separate exe, install
// or start step, ever. It used to run inside the main launcher
// (a launcher heal/restart killed printing, nobody restarted
// it) and the counter watchdog only watched for process exit,
// so a hung-but-alive service (sleep/resume, spooler stall)
// stayed dead until the app was reopened. Now: health probe
// every 10s whether the child is alive or not, two missed
// probes = kill + restart, sleep/resume re-checks at once.
let counterPrinterWatchdog = null;
let printerProbeFails = 0;
let printerRestarting = false;
function counterPrinterAnswers() {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port: PRINTER_PORT, path: "/status", timeout: 1_500 },
      (res) => { res.resume(); resolve(res.statusCode === 200); },
    );
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.on("error", () => resolve(false));
  });
}
async function supervisePrinter() {
  if (quitting || printerRestarting) return;
  const ok = await counterPrinterAnswers();
  if (quitting) return;
  if (ok) { printerProbeFails = 0; return; }
  printerProbeFails++;
  // One miss can be a busy spooler moment; two in a row is a
  // dead or hung service. A live-but-hung child is killed and
  // restarted — process exit alone is no longer the only signal.
  if (printerProbeFails < 2 && counterPrinter) return;
  printerRestarting = true;
  try {
    if (counterPrinter && counterPrinter.pid) {
      log("Printer service is not answering; restarting it inside this app.");
      await killProcessTreeAsync(counterPrinter.pid);
      counterPrinter = null;
      await new Promise((r) => setTimeout(r, 800));
    }
    printerProbeFails = 0;
    if (!quitting) startCounterPrinter();
  } finally {
    printerRestarting = false;
  }
}
function startCounterPrinter() {
  if (!counterPrinterWatchdog) {
    counterPrinterWatchdog = setInterval(() => { void supervisePrinter(); }, 10_000);
    counterPrinterWatchdog.unref?.();
    // Sleep/resume (owner: printer band ho jata hai aksar):
    // USB/spooler/service state is re-checked the moment the
    // computer wakes, not at the next slip.
    try {
      powerMonitor.on("resume", () => {
        printerProbeFails = 1;
        setTimeout(() => { void supervisePrinter(); }, 1_500).unref?.();
      });
    } catch { /* powerMonitor unavailable in dev */ }
  }
  if (counterPrinter) return;
  const printerPath = join(RES, "offline", "printer.mjs");
  if (!existsSync(printerPath)) {
    log(`Printer service file missing: ${printerPath}`);
    return;
  }
  const child = spawn(process.execPath, [printerPath], {
    cwd: DATA_DIR,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      OFFLINE_PRINTER_PORT: String(PRINTER_PORT),
      OFFLINE_HOME_DIR: DATA_DIR,
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  counterPrinter = child;
  child.stdout.on("data", (d) => log(String(d).trimEnd()));
  child.stderr.on("data", (d) => log(String(d).trimEnd()));
  child.on("error", (e) => {
    log(`Printer service could not start: ${e.message}`);
    if (counterPrinter === child) counterPrinter = null;
  });
  child.on("exit", (code) => {
    log(`Printer service exited with code ${code}.`);
    if (counterPrinter === child) counterPrinter = null;
    if (!quitting) {
      // Port already held by a healthy service = fine, watchdog
      // keeps watch; otherwise restart in 3s.
      setTimeout(() => { void supervisePrinter(); }, 3_000).unref?.();
    }
  });
  log("Printer service starting inside this app.");
}

function stopAll() {
  quitting = true;
  stopCounterLoop();
  // Stop the database cleanly first, then the launcher tree.
  // Database tools may run from the app-data runtime copy (install
  // path contains "&", which breaks initdb shell commands).
  const pgCtl = pgCtlPath();
  const pgData = join(DATA_DIR, "data", "pgdata");
  if (pgCtl && existsSync(join(pgData, "PG_VERSION"))) {
    spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
      timeout: 30_000,
      windowsHide: true,
    });
  }
  // Printer service stays up through a startup heal: it is
  // supervised separately and slips must keep printing.
  startCounterPrinter();
  if (launcher && launcher.pid) {
    killProcessTree(launcher.pid);
    launcher = null;
  }
}

function splashWindow() {
  // Click karte hi poori window foran (KKR jaisi): choti splash
  // phir doosri window swap wala jhatka/delay nahi — yehi window
  // POS ban jati hai, database peeche start hota rehta hai.
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    autoHideMenuBar: true,
    show: true,
    backgroundColor: "#3d0f0f",
    title: `Cash & Carry Offline POS v${VERSION}`, icon: APP_ICON,
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
      // Pehla tab (Server) apni alag session partition par —
      // tabs.cjs; har tab ka login doosre se alag rehta hai.
      partition: partitionFor(PRIMARY_TAB_ID),
    },
  });
  win.maximize();
  keepWarmOnClose(win);
  // Splash bhi busy-cursor suppression ke andar (cursor-mode.cjs):
  // ye window baad mein mainWindow banti hai aur wahan
  // installRendererRecovery bhi yahi injection lagata hai, lekin
  // splash ki pehli data-URL screen us se pehle load hoti hai.
  if (busyCursorSuppressed()) {
    win.webContents.on("dom-ready", () => {
      if (!win.isDestroyed()) win.webContents.insertCSS(BUSY_CURSOR_CSS).catch(() => {});
    });
  }
  win.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(
        `<body style="font-family:Segoe UI,Arial,sans-serif;background:#3d0f0f;color:#fff;
          display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0">
          <div style="width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px">AK</div>
          <h1 style="margin:0 0 8px">Cash &amp; Carry Offline POS</h1><p style="opacity:.7;margin:0 0 6px">Version ${VERSION}</p>
          <p id="status" style="opacity:.85;margin:0">Opening…</p>
          <p style="opacity:.6;font-size:13px">Your shop data is safe. After the first open, closing and reopening is instant.</p>
        </body>`,
      ),
  );
  return win;
}

// Desktop tabs (owner Dec 31, 2026, Candela style): the POS
// window carries a tab bar on top. The first tab IS the window
// itself (labelled Server on the main computer, Counter on a
// counter — see tabs.cjs); "+" opens extra tabs, each a
// WebContentsView with its OWN session partition
// (persist:tab-<id>), so every tab can be signed in as a
// different user and one tab's logout never touches another.
// Switching only shows/hides views — nothing reloads, every
// tab keeps its page and scroll exactly as it was. All state
// decisions (labels, close guard, active tab) live in the pure
// tabs.cjs state machine; this section only owns the views.
//
// Collapsible bar (owner Dec 31, 2026, later order): the bar
// is NOT a permanent strip. Electron 33 never exposes the
// window's OWN WebContentsView through contentView.children
// (live-probed on 33.2.1), so the primary tab's page cannot
// be pushed down — a permanent strip overlay buried the top
// of the page (the sidebar brand header) on every screen.
// The bar now rests COLLAPSED: a slim handle pill floats at
// the top-centre and every view gets the full window height.
// Hover/click on the pill expands the full bar and moves
// every tab view below it; picking a tab, opening a new one,
// the pointer leaving, or the Hide button collapses it
// again. Geometry + both chrome pages live in the pure
// tab-bar-layout.cjs; this section only applies the bounds.
let tabHost = null; // { win, state, bar, handle, expanded, views: Map<id, view>, homeUrl, probeTimer }

function pushTabState(host) {
  if (!host) return;
  const payload = {
    role: host.state.role,
    tabs: tabBarModel(host.state),
  };
  if (host.bar && !host.bar.webContents.isDestroyed()) {
    host.bar.webContents.send("tabs:state", payload);
  }
  if (host.handle && !host.handle.webContents.isDestroyed()) {
    host.handle.webContents.send("tabs:state", payload);
  }
}

// Show exactly the active tab's view; every other tab view is
// hidden but kept alive — a switch never loads or reloads a page.
function showActiveTab(host) {
  for (const [id, view] of host.views) {
    try { view.setVisible(id === host.state.activeId); } catch { /* view gone */ }
  }
  layoutTabHost(host);
  raiseTabChrome(host);
  pushTabState(host);
}

// The tab chrome (full bar + collapsed handle) belongs to the
// whole app, never to one tab's page (owner Jan 1 2027, item
// 5): it must stay on top of EVERY tab view, whichever tab is
// active. Child views paint in add order — a tab view added
// after the chrome would cover the collapsed handle, and with
// it the only road back to the Server tab. Re-adding the two
// chrome views lifts them back to the top; their pages and
// state are untouched by the move.
function raiseTabChrome(host) {
  if (!host || host.win.isDestroyed()) return;
  for (const chrome of [host.bar, host.handle]) {
    if (!chrome) continue;
    try {
      host.win.contentView.removeChildView(chrome);
      host.win.contentView.addChildView(chrome);
    } catch { /* chrome gone */ }
  }
}

function layoutTabHost(host) {
  if (!host || host.win.isDestroyed()) return;
  const { width, height } = host.win.getContentBounds();
  const layout = computeTabLayout({ width, height, expanded: host.expanded === true });
  // Expanded: the full bar shows and the handle hides. Collapsed:
  // only the slim handle pill shows and every tab view gets the
  // FULL window — the page header is never under a strip. (The
  // window's own page cannot be bounds-managed in Electron 33 —
  // see the section header — which is exactly why the resting
  // state is collapsed and the bar collapses again the moment
  // a tab is picked.)
  if (host.bar) {
    try {
      if (layout.bar) {
        host.bar.setBounds(layout.bar);
        host.bar.setVisible(true);
      } else {
        host.bar.setVisible(false);
      }
    } catch { /* bar gone */ }
  }
  if (host.handle) {
    try {
      if (layout.handle) {
        host.handle.setBounds(layout.handle);
        host.handle.setVisible(true);
      } else {
        host.handle.setVisible(false);
      }
    } catch { /* handle gone */ }
  }
  for (const view of host.views.values()) {
    try { view.setBounds(layout.area); } catch { /* view gone */ }
  }
}

/** Expand or collapse the tab bar (owner Dec 31, 2026:
 *  hover/click on the slim handle expands it; it must never
 *  sit on the header as a permanent strip). */
function setBarExpanded(host, expanded) {
  if (!host || host.win.isDestroyed()) return;
  if (host.expanded === expanded) return;
  host.expanded = expanded;
  layoutTabHost(host);
}

async function probeTabUserName(host, tabId) {
  const view = host.views.get(tabId);
  if (!view || view.webContents.isDestroyed()) return;
  try {
    if (!/^https?:\/\//.test(view.webContents.getURL())) return;
    const account = await Promise.race([
      view.webContents.executeJavaScript(
        "fetch('/api/me').then(async r=>{if(!r.ok)return{signedIn:false,name:null};" +
        "const j=await r.json().catch(()=>null);" +
        "const u=j&&j.user?j.user:null;" +
        "return{signedIn:!!u,name:u?(u.full_name||(u.email?String(u.email).split('@')[0]:null)):null}}).catch(()=>null)",
        true,
      ),
      new Promise((resolve) => setTimeout(() => resolve(null), 2_000)),
    ]).catch(() => null);
    if (tabHost !== host) return;
    // Signed in: label takes the user's name. Signed out: the
    // label falls back to "Tab N". No answer: label untouched.
    if (account && typeof account.signedIn === "boolean"
        && setTabUserName(host.state, tabId, account.signedIn ? account.name : null)) {
      pushTabState(host);
    }
  } catch { /* label probe is best effort */ }
}

function openNewTab(host) {
  if (!host || host.win.isDestroyed()) return;
  const tab = addTab(host.state);
  const view = new WebContentsView({
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
      partition: partitionFor(tab.id),
    },
  });
  host.views.set(tab.id, view);
  // Extra tabs are never the machine's own primary tab: mark
  // the partition before the first page loads, so a counter's
  // saved-login auto sign-in cannot fire here and hijack the
  // tab the user opened to sign in with a different ID.
  try {
    const rawHome = typeof host.homeUrl === "function" ? host.homeUrl() : host.homeUrl;
    const cookieUrl = rawHome ? new URL(rawHome).origin + "/" : null;
    if (cookieUrl) {
      void session
        .fromPartition(partitionFor(tab.id))
        .cookies.set({ url: cookieUrl, name: "cc_primary_tab", value: "0", path: "/" })
        .catch(() => {});
    }
  } catch { /* marker is best-effort */ }
  view.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  if (busyCursorSuppressed()) {
    view.webContents.on("dom-ready", () => {
      if (!view.webContents.isDestroyed()) {
        view.webContents.insertCSS(BUSY_CURSOR_CSS).catch(() => {});
      }
    });
  }
  view.webContents.on("did-navigate", () => { void probeTabUserName(host, tab.id); });
  host.win.contentView.addChildView(view);
  const url = host.homeUrl();
  if (url) view.webContents.loadURL(url).catch(() => {});
  showActiveTab(host);
  log(`New tab opened (Tab ${tab.id}); it has its own sign-in session.`);
}

// Session release on close (owner Dec 31, 2026): a tab that
// closes — or the app quitting — must give its sign-in back at
// once. Before this, closing a tab only destroyed the view; the
// account's active-session row stayed behind in the database,
// so the Server page kept showing that account "Connected" on
// a stale heartbeat and the login page walled the same account
// out with "already logged in" although it was signed in
// nowhere. Release = the app's own logout call with that tab
// partition's cookies (the route deletes the holder row), then
// the partition's cookies are cleared so no ghost sign-in
// survives in a dead partition. Best-effort and bounded: a
// close must never hang on it.
async function releaseTabSession(tabId) {
  try {
    const sess = session.fromPartition(partitionFor(tabId));
    const cookies = await sess.cookies.get({
      url: `http://127.0.0.1:${APP_PORT}/`,
    });
    const header = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    if (header) {
      await new Promise((resolve) => {
        const req = http.request(
          {
            host: "127.0.0.1", port: APP_PORT, path: "/api/auth/logout",
            method: "POST", timeout: 1500,
            headers: { cookie: header, "content-length": "0" },
          },
          (res) => { res.resume(); res.on("end", resolve); },
        );
        req.on("error", () => resolve());
        req.on("timeout", () => { req.destroy(); resolve(); });
        req.end();
      });
    }
    await sess.clearStorageData({ storages: ["cookies"] }).catch(() => {});
  } catch { /* best-effort: the presence window ages any leftover out */ }
}

/** Release every tab session this window ever held (app quit)
 *  — except the one the quit plan keeps (owner Jan 1 2027, item
 *  5): on the main computer the Server tab's sign-in is
 *  REMEMBERED on this machine, so the software opens with the
 *  Server tab already signed in. Its session is never released
 *  here and its partition cookies stay on disk; an explicit
 *  Logout inside that tab still ends it at once. Every other
 *  tab — and every tab on a counter — releases as before, so no
 *  account is stranded as "connected" behind a closed app. */
async function releaseAllTabSessions() {
  const ids = new Set([PRIMARY_TAB_ID]);
  const keep = new Set();
  try {
    const state = tabHost?.state;
    if (state) {
      for (const t of state.tabs ?? []) ids.add(t.id);
      for (let id = PRIMARY_TAB_ID + 1; id < (state.nextId ?? PRIMARY_TAB_ID + 1); id++) ids.add(id);
      for (const id of quitReleasePlan(state).keep) keep.add(id);
    }
  } catch { /* primary only */ }
  const release = [...ids].filter((id) => !keep.has(id));
  await Promise.race([
    Promise.all(release.map((id) => releaseTabSession(id))),
    new Promise((resolve) => setTimeout(resolve, 2500)),
  ]);
}

async function closeTabFlow(win, host, tabId, confirmed = false) {
  const decision = requestCloseTab(host.state, tabId, { confirmed });
  if (decision.action === "confirm") {
    // Server tab (tabs.cjs guard): closing it takes the shop
    // server down with the app — warn before anything closes.
    const { response } = await dialog.showMessageBox(win, {
      type: "warning",
      buttons: ["Cancel", "Close Server Tab"],
      defaultId: 0,
      cancelId: 0,
      title: "Close Server tab?",
      message: "Closing the Server tab will disconnect all counters from this computer.",
      detail: "The POS app on this computer will exit and every counter will show Main computer disconnected until the app is opened again. Shop data is safe.",
    });
    if (response === 1) return closeTabFlow(win, host, tabId, true);
    return;
  }
  if (decision.action === "close-window") {
    // The primary tab IS the window. A confirmed Server close is
    // a full app exit (that is what disconnects the counters);
    // a Counter close keeps the normal window-close behaviour
    // (warm in the tray where a tray exists).
    if (host.state.role === "main") {
      quitting = true;
      app.quit();
    } else if (!win.isDestroyed()) {
      win.close();
    }
    return;
  }
  if (decision.action === "close") {
    // Pehle is tab ki sign-in release karo (upar wala note),
    // phir view band — band tab ki session kabhi peeche nahi
    // rehni chahiye.
    await releaseTabSession(decision.tabId);
    const view = host.views.get(decision.tabId);
    if (view) {
      try { win.contentView.removeChildView(view); } catch { /* already gone */ }
      try { view.webContents.close(); } catch { /* already gone */ }
      host.views.delete(decision.tabId);
    }
    showActiveTab(host);
  }
}

// Only the tab chrome views (the full bar and the collapsed
// handle) of the live tab host may drive the tabs — a POS page
// (any tab) can never open/close/switch tabs or move the bar.
function tabHostForSender(event) {
  const host = tabHost;
  if (!host || host.win.isDestroyed()) return null;
  if (event.sender === host.bar.webContents) return host;
  if (host.handle && event.sender === host.handle.webContents) return host;
  return null;
}
ipcMain.on("tabs:new-tab", (event) => {
  const host = tabHostForSender(event);
  if (host) {
    openNewTab(host);
    // The new tab is on screen now — the bar goes back to its
    // slim handle so the page header is fully visible again.
    setBarExpanded(host, false);
  }
});
ipcMain.on("tabs:switch-tab", (event, id) => {
  const host = tabHostForSender(event);
  if (host && switchTab(host.state, id)) {
    showActiveTab(host);
    setBarExpanded(host, false);
  }
});
ipcMain.on("tabs:close-tab", (event, id) => {
  const host = tabHostForSender(event);
  if (host) void closeTabFlow(host.win, host, id);
});
ipcMain.on("tabs:expand", (event) => {
  const host = tabHostForSender(event);
  if (host) setBarExpanded(host, true);
});
ipcMain.on("tabs:collapse", (event) => {
  const host = tabHostForSender(event);
  if (host) setBarExpanded(host, false);
});
ipcMain.on("tabs:bar-enter", (event) => {
  // The bar page runs its own leave-grace timer; an enter only
  // needs the bar to stay/be expanded while the pointer is on it.
  const host = tabHostForSender(event);
  if (host) setBarExpanded(host, true);
});

function attachTabBar(win, { role, homeUrl }) {
  if (!win || win.isDestroyed()) return null;
  if (tabHost && tabHost.win === win) return tabHost;
  const state = createTabs({ role });
  const bar = new WebContentsView({
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  const handle = new WebContentsView({
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  // The handle page is transparent around its pill — the view
  // itself must be transparent too, or the pill floats inside
  // a white box instead of over the page.
  try { handle.setBackgroundColor("#00000000"); } catch { /* older Electron: page bg shows */ }
  // The bar rests collapsed (owner Dec 31, 2026): expanded is
  // only ever a momentary state while the user works the tabs.
  const host = { win, state, bar, handle, expanded: false, views: new Map(), homeUrl, probeTimer: null };
  tabHost = host;
  if (role === "main") {
    // Only the primary partition of a main machine is the Server
    // tab. Mark that exact session so its login form can prefill
    // the reserved `server` username; extra tabs and counters do
    // not receive this cookie because their partitions differ.
    try {
      const rawHome = typeof homeUrl === "function" ? homeUrl() : homeUrl;
      const cookieUrl = rawHome ? new URL(rawHome).origin + "/" : null;
      if (cookieUrl) {
        void session
          .fromPartition(partitionFor(PRIMARY_TAB_ID))
          .cookies.set({ url: cookieUrl, name: "cc_server_tab", value: "1", path: "/" })
          .catch(() => {});
      }
    } catch { /* prefill is best-effort; manual entry still works */ }
  }
  if (role === "counter") {
    // Only the primary partition of a counter is the counter's
    // OWN tab (owner Dec 31, 2026): the saved-login auto
    // sign-in belongs there alone. A new tab opened by hand is
    // marked cc_primary_tab=0 in openNewTab, so its login page
    // stays a plain form where ANY other ID — another counter
    // or the owner — can sign in with its own separate session.
    // Older desktop builds set neither cookie and the login
    // page keeps its legacy behaviour for them.
    try {
      const rawHome = typeof homeUrl === "function" ? homeUrl() : homeUrl;
      const cookieUrl = rawHome ? new URL(rawHome).origin + "/" : null;
      if (cookieUrl) {
        void session
          .fromPartition(partitionFor(PRIMARY_TAB_ID))
          .cookies.set({ url: cookieUrl, name: "cc_primary_tab", value: "1", path: "/" })
          .catch(() => {});
      }
    } catch { /* marker is best-effort; manual login still works */ }
  }
  win.contentView.addChildView(bar);
  win.contentView.addChildView(handle);
  bar.webContents.on("did-finish-load", () => pushTabState(host));
  bar.webContents.loadURL(tabBarHtml()).catch(() => {});
  handle.webContents.on("did-finish-load", () => pushTabState(host));
  handle.webContents.loadURL(tabHandleHtml()).catch(() => {});
  win.on("resize", () => layoutTabHost(host));
  host.probeTimer = setInterval(() => {
    for (const id of host.views.keys()) void probeTabUserName(host, id);
  }, 30_000);
  if (host.probeTimer.unref) host.probeTimer.unref();
  win.once("closed", () => {
    if (host.probeTimer) clearInterval(host.probeTimer);
    for (const view of host.views.values()) {
      try { view.webContents.close(); } catch { /* already gone */ }
    }
    host.views.clear();
    if (tabHost === host) tabHost = null;
  });
  layoutTabHost(host);
  showActiveTab(host);
  return host;
}

ipcMain.handle("offline:retry", async () => {
  log("Retry pressed on startup-error screen.");
  quitting = false;
  transitioning = true;
  if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.close(); mainWindow = null; }
  transitioning = false;
  await boot().catch((e) => scheduleAutoHeal(String(e.message || e)));
  return true;
});

// Saved login (owner Dec 15, 2026: username/password yaad rakho,
// account login stay kare): credentials encrypted with Windows
// DPAPI (Electron safeStorage) in the app data folder — never
// plain text. Only the local/LAN login page may read or write it.
const SAVED_LOGIN_FILE = () => join(DATA_DIR, "saved-login.bin");
function savedLoginSenderOk(event) {
  try {
    const url = new URL(event.senderFrame.url);
    const host = url.hostname.toLowerCase();
    const local =
      host === "localhost" || host.endsWith(".local") ||
      /^127\./.test(host) || /^10\./.test(host) ||
      /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    return local && url.pathname.startsWith("/login");
  } catch { return false; }
}
function localAppSenderOk(event) {
  try {
    const url = new URL(event.senderFrame.url);
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".local") ||
      /^127\./.test(host) || /^10\./.test(host) ||
      /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  } catch { return false; }
}
function savedLoginEncryptionOk() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  // Linux par secret service (gnome-keyring/kwallet) na ho to
  // Electron basic_text par girta hai jo asal encryption nahi —
  // password waisay save nahi karna.
  try {
    if (IS_LINUX && safeStorage.getSelectedStorageBackend?.() === "basic_text") return false;
  } catch { /* older Electron */ }
  return true;
}
ipcMain.handle("offline:saved-login-get", (event) => {
  if (!savedLoginSenderOk(event)) return null;
  try {
    if (!savedLoginEncryptionOk()) return null;
    const plain = safeStorage.decryptString(readFileSync(SAVED_LOGIN_FILE()));
    const saved = JSON.parse(plain);
    if (typeof saved.username === "string" && typeof saved.password === "string") {
      // Role rides along so the login page can auto sign-in ONLY
      // a counter computer whose session was lost (main IP
      // changed); the main/owner computer always signs in by
      // hand. Older login pages ignore the extra field.
      return { username: saved.username, password: saved.password, role: currentRole };
    }
  } catch { /* nothing saved yet */ }
  return null;
});
ipcMain.handle("offline:saved-login-save", (event, username, password) => {
  if (!savedLoginSenderOk(event)) return false;
  if (typeof username !== "string" || typeof password !== "string") return false;
  if (!username || !password || username.length > 200 || password.length > 200) return false;
  try {
    if (!savedLoginEncryptionOk()) return false;
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(
      SAVED_LOGIN_FILE(),
      safeStorage.encryptString(JSON.stringify({ username, password })),
      { mode: 0o600 },
    );
    return true;
  } catch { return false; }
});
ipcMain.handle("offline:saved-login-clear", (event) => {
  if (!savedLoginSenderOk(event)) return false;
  try { rmSync(SAVED_LOGIN_FILE(), { force: true }); } catch { /* best effort */ }
  return true;
});

ipcMain.handle("offline:app-version", () => VERSION);

// License (owner Dec 16): 15-day trial / 1-month signed keys,
// offline verify (public key only in the app). Expiry shows the
// renewal screen in the renderer; shop data is never deleted and
// the data/backup folder stays reachable from that screen.
const LICENSE_FILE = () => join(DATA_DIR, "license.json");
function licenseMachineCode() {
  return machineCodeFrom([os.hostname(), os.platform(), os.arch(), os.userInfo().username]);
}
function readLicenseState() {
  try { return JSON.parse(readFileSync(LICENSE_FILE(), "utf8")); } catch { return {}; }
}
function writeLicenseState(state) {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(LICENSE_FILE(), JSON.stringify(state, null, 2), { mode: 0o600 });
  } catch { /* best effort */ }
}
function licenseStatusNow() {
  // Counter computers hold no license of their own (owner
  // Dec 31, 2026): the shop license lives on the main computer
  // and the counter inherits its evaluated state from the
  // discovery replies. The local trial clock never starts on a
  // counter, no trial bar shows, and no local state is written.
  if (currentRole === "counter") {
    return inheritedLicenseStatus(lastFoundMain ? lastFoundMain.license : null);
  }
  const now = Date.now();
  const state = readLicenseState();
  const status = evaluateLicense(state, { now, machineCode: licenseMachineCode() });
  // First licensed run starts the 15-day trial; lastSeenAt powers
  // the clock-back guard. Never move lastSeenAt backwards.
  const next = { ...state };
  if (!next.key && typeof next.trialStartedAt !== "number") next.trialStartedAt = now;
  if (typeof next.lastSeenAt !== "number" || now > next.lastSeenAt) next.lastSeenAt = now;
  if (JSON.stringify(next) !== JSON.stringify(state)) writeLicenseState(next);
  return { ...status, machineCode: licenseMachineCode() };
}
ipcMain.handle("offline:license-status", () => licenseStatusNow());
ipcMain.handle("offline:license-activate", (event, key) => {
  if (!localAppSenderOk(event)) return { ok: false, error: "Enter the license key in the offline POS app." };
  if (currentRole === "counter") {
    return { ok: false, error: "This counter uses the main computer's license. Please enter the renewal key on the main computer." };
  }
  if (typeof key !== "string" || key.length > 4000) {
    return { ok: false, error: "This license key is not valid. Please check the key and try again." };
  }
  const result = verifyLicenseKey(key, { machineCode: licenseMachineCode() });
  if (!result.ok) return { ok: false, error: result.error };
  const state = readLicenseState();
  writeLicenseState({
    ...state,
    key: key.trim(),
    activatedAt: Date.now(),
    lastSeenAt: Math.max(Date.now(), state.lastSeenAt || 0),
  });
  log(`License activated: ${result.payload.plan} for ${result.payload.shop}, expires ${new Date(result.payload.exp * 1000).toISOString()}`);
  return { ok: true, status: licenseStatusNow() };
});
ipcMain.handle("offline:license-open-data-folder", (event) => {
  if (!localAppSenderOk(event)) return false;
  try { mkdirSync(DATA_DIR, { recursive: true }); } catch { /* best effort */ }
  shell.openPath(DATA_DIR);
  return true;
});
ipcMain.handle("offline:check-updates", () => {
  // Counter: update sirf main computer se LAN par, main ke
  // update ke baad. Feed se kabhi nahi (owner Dec 21, 2026).
  if (currentRole === "counter" && lastFoundMain &&
      compareVersions(lastFoundMain.version, VERSION) > 0) {
    void lanUpdateFromMain(lastFoundMain);
    return true;
  }
  checkForUpdates(true);
  return true;
});

// Header Sync popup (owner Dec 16): premium popup from the top
// header, no sidebar panel. Registration is token-free — the
// owner signs in once with the live owner account and the server
// issues the device credential directly to this main computer.

// Sync server address (owner Dec 24, 2026): the owner picks the
// sync subdomain himself in the popup (pos.akcc.pk once it is set
// up) — no address is baked into the app any more. The chosen
// address is saved in sync-server.json; sync-config.json (the
// address + device token the worker actually uses) is rewritten
// ONLY by a successful register, so changing the address can
// never strand the live connection or its unsynced work.
function savedSyncServerUrl() {
  try {
    const saved = JSON.parse(readFileSync(join(DATA_DIR, SYNC_SERVER_FILE), "utf8"));
    const norm = normalizeSyncServerUrl(saved?.serverUrl || "");
    return norm.ok ? norm.serverUrl : null;
  } catch { return null; }
}
function configuredSyncServerUrl() {
  try {
    const cfg = JSON.parse(readFileSync(join(DATA_DIR, "sync-config.json"), "utf8"));
    const norm = normalizeSyncServerUrl(cfg?.serverUrl || "");
    return norm.ok && cfg.deviceToken ? norm.serverUrl : null;
  } catch { return null; }
}
// Retired sync address — REVERSED (owner Dec 24, 2026, later
// the same day): any domain the owner types may connect; the
// only guard is the server-side one-main-computer lock. The
// cleanup below is therefore a permanent no-op
// (planRetiredSyncCleanup always returns false) — a stored
// registration is never moved aside or refused for its
// address, cashcarry.asanaipos.com included.
function retireLegacySyncServer() {
  const read = (name) => {
    try { return JSON.parse(readFileSync(join(DATA_DIR, name), "utf8")); } catch { return null; }
  };
  const cfg = read("sync-config.json");
  const saved = read(SYNC_SERVER_FILE);
  const plan = planRetiredSyncCleanup({
    configUrl: cfg?.serverUrl || null,
    savedUrl: saved?.serverUrl || null,
  });
  const retire = (name) => {
    const from = join(DATA_DIR, name);
    let to = join(DATA_DIR, `${name}.retired.bak`);
    if (existsSync(to)) to = join(DATA_DIR, `${name}.retired-${Date.now()}.bak`);
    renameSync(from, to);
    log(`[sync] Retired the old sync server address stored in ${name} (moved aside, not deleted). No sync server is set now — the owner connects his own address from the Sync popup.`);
  };
  try {
    if (plan.retireConfig && cfg) retire("sync-config.json");
    if (plan.retireSaved && saved) retire(SYNC_SERVER_FILE);
  } catch (e) { log(`[sync] Could not retire the old sync server files: ${e.message}`); }
  return plan;
}
// Header Sync dot real connection probe (owner Dec 24, 2026):
// the dot is green only when a probe just proved the connection
// (sync-connection.cjs) — a stored registration alone proves
// nothing. Results are cached per target so the header's status
// polls (15 s, 2 s with the popup open) never hammer the sync
// server or the LAN.
const syncProbeCache = new Map();
async function probeSyncCloud(serverUrl, deviceToken) {
  const key = `cloud:${serverUrl}`;
  const cached = syncProbeCache.get(key);
  if (probeCacheFresh(cached, Date.now())) return cached.ok;
  let ok = false;
  try {
    const res = await fetch(`${serverUrl}/api/offline-sync/ping`, {
      headers: { Authorization: `Bearer ${deviceToken}` },
      signal: AbortSignal.timeout(4_000),
    });
    ok = res.ok;
  } catch { ok = false; }
  syncProbeCache.set(key, { at: Date.now(), ok });
  return ok;
}
async function probeSyncMain() {
  const cached = syncProbeCache.get("main");
  if (probeCacheFresh(cached, Date.now())) return cached.ok;
  let ok = false;
  try {
    const cfg = readRoleConfig();
    if (cfg?.mainHost) ok = await probeMain(cfg.mainHost, APP_PORT);
  } catch { ok = false; }
  syncProbeCache.set("main", { at: Date.now(), ok });
  return ok;
}
ipcMain.handle("offline:sync-status", async () => {
  let status = {};
  try { status = JSON.parse(readFileSync(join(DATA_DIR, "sync-status.json"), "utf8")); } catch { /* never synced */ }
  let configured = false;
  let configuredServerUrl = null;
  let configuredDeviceToken = null;
  try {
    const cfg = JSON.parse(readFileSync(join(DATA_DIR, "sync-config.json"), "utf8"));
    // Any saved address counts (owner Dec 24, 2026 reversal —
    // no address is retired); isRetiredSyncServerUrl is always
    // false now.
    configured = Boolean(cfg.serverUrl && cfg.deviceToken) && !isRetiredSyncServerUrl(cfg.serverUrl);
    if (configured) {
      configuredServerUrl = cfg.serverUrl;
      configuredDeviceToken = cfg.deviceToken;
    }
  } catch { /* not connected yet */ }
  const settingsNow = syncSettings();
  const probeKind = planSyncProbe({
    role: currentRole,
    configured,
    syncEnabled: settingsNow.syncEnabled,
  });
  let cloudProbeOk;
  let mainProbeOk;
  if (probeKind === "cloud" && configuredServerUrl && configuredDeviceToken) {
    cloudProbeOk = await probeSyncCloud(configuredServerUrl, configuredDeviceToken);
  } else if (probeKind === "main") {
    mainProbeOk = await probeSyncMain();
  }
  const connected = resolveSyncConnected({
    role: currentRole,
    configured,
    syncEnabled: settingsNow.syncEnabled,
    cloudProbeOk,
    mainProbeOk,
  });
  // Data movement report (owner Dec 24, 2026): the worker's
  // per-run history + in-flight progress, read raw — the popup
  // filters and renders them. Missing files mean "no sync has
  // run yet", never an error.
  let history = [];
  try {
    const parsed = JSON.parse(readFileSync(join(DATA_DIR, "sync-history.json"), "utf8"));
    if (Array.isArray(parsed)) history = parsed.slice(0, 200);
  } catch { /* no history yet */ }
  let progress = null;
  try {
    const p = JSON.parse(readFileSync(join(DATA_DIR, "sync-progress.json"), "utf8"));
    if (p && Date.now() - new Date(p.at).getTime() < 10 * 60_000) progress = p;
  } catch { /* no run in flight */ }
  return {
    ...settingsNow,
    role: currentRole,
    running: syncRunning,
    configured,
    // Real connection state for the header Sync dot (owner
    // Dec 24, 2026): probe-proven just now, never inferred from
    // the mere presence of a stored registration.
    connected,
    // Sync server address (owner Dec 24, 2026): the popup shows
    // which address this main computer syncs with and prefills the
    // connect form with it — the active config address first, else
    // the last address the owner saved. Never the device token.
    serverUrl: configuredServerUrl || savedSyncServerUrl(),
    lastSyncAt: status.lastRunAt || status.lastPullAt || null,
    pending: status.pending ?? null,
    parked: status.parked ?? null,
    parkedBreakdown: status.parkedBreakdown ?? null,
    pendingByCategory: status.pendingByCategory ?? null,
    categoryPullAt: status.categoryPullAt ?? null,
    conflicts: status.conflicts ?? null,
    skippedCategories: status.skippedCategories ?? null,
    pulled: status.pulled ?? null,
    importMode: status.importMode ?? null,
    importCounts: status.importCounts ?? null,
    fullImportCompletedAt: status.fullImportCompletedAt ?? null,
    // First sync on THIS server still waiting for the owner's
    // choice (owner Dec 24): the popup offers Upload First
    // Time beside the import choices while this is true.
    // (GAP-A1, sync audit Dec 24) Computed LIVE against the
    // configured server, not read blindly from the possibly
    // stale status file: after a fresh register on a new
    // server the old server's completed stamp must not hide
    // the Upload First Time button.
    firstSyncPending: firstSyncPendingLive({
      fullImportCompletedAt: status.fullImportCompletedAt ?? null,
      statusServerUrl: status.importServerUrl || status.serverUrl || null,
      configuredServerUrl,
      statusFirstSyncPending: status.firstSyncPending ?? null,
    }),
    lastError: status.ok === false && status.reason ? String(status.reason) : null,
    // Same-data check from the last run (owner Dec 26, 2026):
    // per-group Offline vs Live counts, computed by the worker
    // against the server's counts endpoint. The popup renders
    // it as a table so the owner can SEE both sides match.
    compare: status.compare ?? null,
    history,
    // Owner Dec 24, 2026: the progress line must stay visible
    // for the whole run and its result — the file is already
    // freshness-gated above (10 minutes), so pass it through in
    // every phase (starting / sending / receiving / done /
    // error), not only while the running flag is up.
    progress,
    disconnectReason: connected
      ? null
      : syncDisconnectReason({
          role: currentRole,
          configured,
          syncEnabled: settingsNow.syncEnabled,
          probeOk: currentRole === "counter" ? mainProbeOk : cloudProbeOk,
          lastError: status.ok === false && status.reason ? String(status.reason) : null,
        }),
  };
});
// Test Connection (owner Dec 24, 2026): an explicit, FRESH
// check from the popup — never the cached probe. Configured
// main computers test with their device token; before sign-in
// the typed address is tested on its own so the owner knows
// the address is a real sync server before typing a password.
ipcMain.handle("offline:sync-test", async (event, typedServer) => {
  if (!localAppSenderOk(event)) return { ok: false, reachable: false, message: "Open Sync from the offline POS on the main computer." };
  if (currentRole === "counter") {
    const ok = await probeSyncMain();
    return ok
      ? { ok: true, reachable: true, message: "Connected — the main computer answered." }
      : { ok: false, reachable: false, message: "Not connected — the main computer is not reachable from this counter right now." };
  }
  let cfg = null;
  try { cfg = JSON.parse(readFileSync(join(DATA_DIR, "sync-config.json"), "utf8")); } catch { /* not registered */ }
  const configured = Boolean(cfg?.serverUrl && cfg?.deviceToken) && !isRetiredSyncServerUrl(cfg.serverUrl);
  let serverUrl = configured ? cfg.serverUrl : null;
  let withToken = configured;
  if (!configured && typeof typedServer === "string" && typedServer.trim()) {
    const norm = normalizeSyncServerUrl(typedServer);
    if (!norm.ok) return { ok: false, reachable: false, message: norm.error };
    serverUrl = norm.serverUrl;
    withToken = false;
  }
  if (!serverUrl) {
    return { ok: false, reachable: false, message: "Enter the sync server address first (for example pos.akcc.pk)." };
  }
  const started = Date.now();
  try {
    const res = await fetch(`${serverUrl}/api/offline-sync/ping`, {
      headers: withToken ? { Authorization: `Bearer ${cfg.deviceToken}` } : {},
      signal: AbortSignal.timeout(8_000),
    });
    await res.text().catch(() => "");
    const verdict = classifySyncPing({ status: res.status, withToken });
    return { ...verdict, serverUrl, ms: Date.now() - started };
  } catch {
    const verdict = classifySyncPing({ networkError: true, withToken });
    return { ...verdict, serverUrl, ms: Date.now() - started };
  }
});
ipcMain.handle("offline:sync-now", (event, quiet, mode) => {
  // Popup actions only from the local/LAN app (the UI itself is
  // gated by the Sync popup permission — owner default, tick to
  // grant; registration stays live-owner-credential only).
  if (!localAppSenderOk(event)) return false;
  if (currentRole !== "main") return false;
  // Only an explicit owner button reaches here: Sync Now
  // (selected), Import All, Full Everything, or Upload First
  // Time (owner Dec 24 — first attach to a fresh sync server).
  const m = ["selected", "import-all", "full-everything", "upload-first", "resend"].includes(mode)
    ? mode : "selected";
  // A popup button press is ALWAYS a manual run (owner Dec 25,
  // 2026): "quiet" only suppresses the completion dialog — it
  // must never demote the press to an auto run. The old line
  // passed manual=false whenever quiet=true (which the popup
  // always sends), so every press silently died on the auto
  // gates (Auto Sync OFF, or the interval gate) — no worker, no
  // progress line, no error, nothing pushed.
  syncNow(true, m, { quiet: quiet === true });
  return true;
});
/** This computer's persistent sync device key (owner Dec 24,
 *  2026): created once, kept in the data folder, presented at
 *  register time so the server can hold the one-main-computer
 *  lock — the same computer may always reconnect, a different
 *  computer is refused until this one is disconnected. The
 *  key never leaves this computer except inside the register
 *  call over HTTPS, and only its hash is stored server-side. */
function syncDeviceKey() {
  const file = join(DATA_DIR, "sync-device-id.json");
  try {
    const stored = JSON.parse(readFileSync(file, "utf8"));
    if (typeof stored?.deviceKey === "string" && /^[A-Za-z0-9-]{16,128}$/.test(stored.deviceKey)) {
      return stored.deviceKey;
    }
  } catch { /* first connect on this computer */ }
  const deviceKey = randomUUID();
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify({ deviceKey }, null, 2), { mode: 0o600 });
  } catch { /* register will retry next time */ }
  return deviceKey;
}
ipcMain.handle("offline:sync-register", async (event, username, password, serverInput) => {
  if (!localAppSenderOk(event)) return { ok: false, error: "Open Sync from the offline POS on the main computer." };
  if (currentRole !== "main") return { ok: false, error: "Sync is set up on the main computer only." };
  if (typeof username !== "string" || typeof password !== "string" ||
      !username.trim() || username.length > 200 || !password || password.length > 200) {
    return { ok: false, error: "Enter the live owner username and password." };
  }
  // Owner Dec 24, 2026: the sync server address comes from the
  // owner's own setting in the popup — typed now, else the last
  // saved address, else the active config's. There is no built-in
  // address any more (the old hardcoded subdomain is gone).
  const typed = typeof serverInput === "string" && serverInput.trim()
    ? normalizeSyncServerUrl(serverInput)
    : null;
  if (typed && !typed.ok) return { ok: false, error: typed.error };
  const currentUrl = configuredSyncServerUrl();
  const targetUrl = typed?.serverUrl || savedSyncServerUrl() || currentUrl;
  if (!targetUrl) {
    return { ok: false, error: "Enter the sync server address first (for example pos.akcc.pk)." };
  }
  const plan = planSyncServerChange({ currentUrl, nextUrl: targetUrl });
  try {
    const res = await fetch(`${targetUrl}/api/offline-sync/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: username.trim(),
        password,
        deviceName: "Main Computer",
        deviceKey: syncDeviceKey(),
      }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.deviceToken) {
      // A failed sign-in changes NOTHING: on a server change the
      // old address + token stay active (planSyncServerChange),
      // so sync keeps working against the old server and no
      // unsynced work is stranded.
      return { ok: false, error: body.error || "Could not connect. Please check the internet and try again." };
    }
    // Store the owner's chosen host (the server's reported origin
    // only wins when it is that same host — see sync-server.cjs).
    const serverUrl = pickRegisteredServerUrl({
      chosenUrl: targetUrl,
      reportedUrl: body.serverUrl || null,
    });
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(
      join(DATA_DIR, "sync-config.json"),
      JSON.stringify({ serverUrl, deviceToken: body.deviceToken }, null, 2),
      { mode: 0o600 },
    );
    writeFileSync(
      join(DATA_DIR, SYNC_SERVER_FILE),
      JSON.stringify({ serverUrl, updatedAt: new Date().toISOString() }, null, 2),
      { mode: 0o600 },
    );
    saveSyncSettings({ ...syncSettings(), syncEnabled: true }, { stamp: false });
    log(`[sync] Registered with sync server ${serverUrl}${plan.action === "reregister" ? " (server address changed; previous config replaced only after this successful sign-in)" : ""}.`);
    // Owner Dec 22: connecting must NOT start importing. The
    // popup now shows the choices; import starts only when the
    // owner presses Sync Now / Import All / Full Everything.
    return { ok: true, shopName: body.shopName || "Alkareem Cash and Carry", serverUrl };
  } catch {
    return { ok: false, error: "Could not connect. Please check the internet and the sync server address, and try again." };
  }
});
/** Disconnect this main computer (owner Dec 24, 2026): tells
 *  the sync server to release the one-main-computer lock (best
 *  effort — if the server is unreachable the local disconnect
 *  still happens and the owner can release the lock from
 *  Live), then removes this computer's registration. The saved
 *  sync server address is kept so reconnecting later is one
 *  sign-in. Unsynced work is NOT deleted: the outbox stays on
 *  this computer and syncs if it ever connects again. */
ipcMain.handle("offline:sync-disconnect", async (event) => {
  if (!localAppSenderOk(event)) return { ok: false, error: "Open Sync from the offline POS on the main computer." };
  if (currentRole !== "main") return { ok: false, error: "Sync is set up on the main computer only." };
  let cfg = null;
  try { cfg = JSON.parse(readFileSync(join(DATA_DIR, "sync-config.json"), "utf8")); } catch { /* not registered */ }
  let serverReleased = false;
  if (cfg?.serverUrl && cfg?.deviceToken && !isRetiredSyncServerUrl(cfg.serverUrl)) {
    try {
      const res = await fetch(`${cfg.serverUrl}/api/offline-sync/disconnect`, {
        method: "POST",
        headers: { Authorization: `Bearer ${cfg.deviceToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      serverReleased = res.ok;
    } catch { /* released locally; owner can release on Live too */ }
  }
  // Moved aside, never deleted (same rule as the retired-host
  // cleanup): a mistaken disconnect can be undone by hand and
  // the file itself holds no shop data beyond the token.
  try {
    renameSync(
      join(DATA_DIR, "sync-config.json"),
      join(DATA_DIR, `sync-config.disconnected-${Date.now()}.json`),
    );
  } catch { /* already gone */ }
  log(`[sync] Disconnected this main computer (server lock ${serverReleased ? "released" : "not confirmed — release it from Live if needed"}).`);
  return { ok: true, serverReleased };
});
ipcMain.handle("offline:sync-settings", (event, next) => {
  if (!localAppSenderOk(event) || currentRole !== "main") return syncSettings();
  const cur = syncSettings();
  saveSyncSettings({
    syncEnabled: typeof next?.syncEnabled === "boolean" ? next.syncEnabled : cur.syncEnabled,
    autoSync: typeof next?.autoSync === "boolean" ? next.autoSync : cur.autoSync,
    intervalMinutes: [1,5,10,15,30,60,120,360,720,1440].includes(next?.intervalMinutes) ? next.intervalMinutes : cur.intervalMinutes,
    // Owner sync customization (Dec 22): per-category direction
    // toggles. The popup only lets the owner change these and
    // this IPC already refuses counters; the worker gates the
    // real queue/push/pull paths with the saved switches.
    categories: normalizeSyncCategories(next?.categories ?? cur.categories),
  });
  return syncSettings();
});

ipcMain.handle("offline:open-log", () => {
  try { mkdirSync(DATA_DIR, { recursive: true }); } catch { /* best effort */ }
  if (existsSync(LOG_FILE)) shell.showItemInFolder(LOG_FILE);
  else shell.openPath(DATA_DIR);
  return true;
});

// Update progress (owner Dec 15): percent/status visible in the
// sidebar Update button so it is clear an update is downloading.
let updateState = { status: "idle", percent: null, version: null };
let updateListenersReady = false;
// LAN counter auto-update state (owner Dec 16).
let lastFoundMain = null;
let lanUpdating = false;
let lastLanAttemptAt = 0;
let lastPackageWaitLogAt = 0;
let lanUpdateServer = null;
// Owner Dec 16: Update click ke baad client ko kuch na karna pare —
// no dialog, no installer wizard. A manual Update click arms the
// install; when the download finishes the app installs silently
// (oneClick NSIS, per-user, no admin prompt) and reopens itself.
// A background check never restarts the app on its own.
let updateInstallArmed = false;
let downloadedUpdateFile = null;
function installUpdateSilently() {
  if (IS_LINUX && !APPIMAGE_PATH) {
    // .deb install: silent update mumkin nahi (admin password
    // chahye). App band nahi hogi; naya .deb download karke
    // install karne ka saaf message.
    updateState = { status: "ready", percent: 100, version: updateState.version };
    log("Linux .deb install cannot update itself silently; download the new .deb from cashcarry.asanaipos.com/offline-updates/ and install it. Shop data is safe.");
    dialog.showMessageBox({
      message: `Update ${updateState.version || ""} is ready. This Linux install (.deb) cannot update itself — please download the new file from cashcarry.asanaipos.com/offline-updates/ and install it. Your shop data is safe.`,
    });
    return;
  }
  updateState = { status: "installing", percent: 100, version: updateState.version };
  log(`Installing update ${updateState.version} silently; app will reopen.`);
  writeUpdateMarker(updateState.version);
  stopAll();
  // Windows (owner Dec 18: update ke baad app khud nahi khulti
  // thi): quitAndInstall ke runAfterFinish par bharosa kaafi
  // nahi tha, aur purana 30s watchdog slow PC par installer ke
  // beech mein purani app relaunch kar deta tha — single-instance
  // lock nayi app ko rok deta, update adhoora reh jata. Ab wahi
  // helper jo counter LAN update use karta hai: app band honay
  // ka wait, silent install, phir exe khud start — installer
  // fail bhi ho to app dobara khulegi, gaib nahi hogi.
  if (IS_WINDOWS && downloadedUpdateFile && existsSync(downloadedUpdateFile)) {
    try {
      const helperFile = join(DATA_DIR, "update-helper.cmd");
      writeFileSync(helperFile, buildUpdateHelperCmd({
        pid: process.pid, installer: downloadedUpdateFile, exePath: process.execPath,
      }));
      // Black findstr console kabhi nahi (owner Dec 19): helper
      // wscript se bilkul hidden chalta hai, cmd ki kaali window
      // screen par aati hi nahi.
      const vbsFile = join(DATA_DIR, "update-helper-hidden.vbs");
      writeFileSync(vbsFile, buildHiddenHelperVbs(helperFile));
      const helper = spawn("wscript.exe", ["//B", "//Nologo", vbsFile], {
        detached: true, stdio: "ignore", windowsHide: true,
      });
      helper.on("error", (e) => log(`Update helper: ${e.message}`));
      helper.unref();
      quitting = true;
      app.quit();
      return;
    } catch (e) {
      log(`Update helper setup failed (${e.message}); using silent installer.`);
    }
  }
  try {
    // Windows silent NSIS args; Linux AppImage par quitAndInstall
    // AppImage file replace karke khud reopen karta hai.
    if (IS_WINDOWS) autoUpdater.quitAndInstall(true, true);
    else autoUpdater.quitAndInstall();
  } catch (e) {
    log(`Silent update install failed (${e.message}); reopening POS.`);
    quitting = false;
    updateState = { status: "error", percent: null, version: updateState.version };
    app.relaunch();
    app.exit(0);
  }
}
ipcMain.handle("offline:update-status", () => updateState);
function checkForUpdates(manual) {
  // Counter kabhi feed se update nahi lega (owner Dec 21, 2026:
  // "counter system par thodi der baad update khud hone lag
  // jati hai, main system se update nahi kiya tha abhi").
  // Pehle MAIN update hoga, phir counter main se LAN par lega.
  if (currentRole === "counter") return;
  if (manual) updateInstallArmed = true;
  if (manual && updateState.status === "ready" && autoUpdater && app.isPackaged) {
    installUpdateSilently();
    return;
  }
  if (!autoUpdater || !app.isPackaged) {
    updateState = { status: "idle", percent: null, version: VERSION };
    return;
  }
  autoUpdater.autoDownload = true;
  // Public update feed (owner Dec 15): the private GitHub release
  // needs a login, so updates come from the shop site feed. Set it
  // explicitly so a stale app-update.yml can never point elsewhere.
  try {
    autoUpdater.setFeedURL({
      provider: "generic",
      url: "https://cashcarry.asanaipos.com/offline-updates/",
    });
  } catch { /* packaged app-update.yml already carries this feed */ }
  if (!updateListenersReady) {
    updateListenersReady = true;
    autoUpdater.on("checking-for-update", () => {
      updateState = { status: "checking", percent: null, version: null };
    });
    autoUpdater.on("update-available", (info) => {
      updateState = { status: "downloading", percent: 0, version: info.version };
    });
    autoUpdater.on("download-progress", (progress) => {
      updateState = {
        status: "downloading",
        percent: Math.max(0, Math.min(100, Math.round(progress.percent || 0))),
        version: updateState.version,
      };
    });
    autoUpdater.on("update-not-available", () => {
      updateState = { status: "up-to-date", percent: null, version: VERSION };
    });
    autoUpdater.on("update-downloaded", (info) => {
      updateState = { status: "ready", percent: 100, version: info.version };
      // Keep the package on the main computer so every counter can
      // take this update over the LAN after the main computer
      // restarts on it (owner Dec 16). Store first, then install.
      const downloadedFile = info.downloadedFile;
      downloadedUpdateFile = downloadedFile || null;
      const store = currentRole === "main" && downloadedFile && existsSync(downloadedFile)
        ? storeUpdatePackage({
            sourceFile: downloadedFile, version: info.version,
            dir: join(DATA_DIR, "updates"), platform: process.platform,
          }).then(() => log(`Update package v${info.version} kept on the main computer for counters.`))
            .catch((e) => log(`Keeping update package for counters: ${e.message}`))
        : Promise.resolve();
      void store.then(() => { if (updateInstallArmed) installUpdateSilently(); });
    });
    autoUpdater.on("error", (e) => {
      updateState = { status: "error", percent: null, version: null };
      updateInstallArmed = false;
      log(`Update check: ${e.message}`);
    });
  }
  updateState = { status: "checking", percent: null, version: null };
  autoUpdater.checkForUpdates()
    .then((result) => {
      if (!result?.updateInfo || result.updateInfo.version === VERSION) {
        if (updateState.status === "checking") {
          updateState = { status: "up-to-date", percent: null, version: VERSION };
        }
        updateInstallArmed = false;
      }
    })
    .catch((e) => {
      updateState = { status: "error", percent: null, version: null };
      updateInstallArmed = false;
      log(`Update: ${e.message}`);
    });
}

// Feed update recheck (audit Dec 18): pehle sirf boot par ek
// check tha — dinon chalne wala main computer naya version
// kabhi nahi dekhta tha. Ab har 6 ghante background check;
// install phir bhi sirf manual Update click (arm) se hoga,
// background check app kabhi khud restart nahi karega.
let feedUpdateTimer = null;
function scheduleFeedUpdateRecheck() {
  if (feedUpdateTimer) return;
  feedUpdateTimer = setInterval(() => {
    if (quitting || lanUpdating) return;
    if (["checking", "downloading", "installing", "ready"].includes(updateState.status)) return;
    checkForUpdates(false);
  }, FEED_UPDATE_RECHECK_MS);
  if (feedUpdateTimer.unref) feedUpdateTimer.unref();
}

// Main computer: serve this version's installer package to
// counters on the shop network, and make sure the package is
// stored locally (updater cache, or one feed download on the main
// computer only when it was installed from a direct download).
function startLanUpdateServer() {
  if (lanUpdateServer) return;
  const dir = join(DATA_DIR, "updates");
  lanUpdateServer = createLanUpdateServer({
    dir, version: VERSION, log, isBlockedAddress: counterAddressBlocked,
  });
  lanUpdateServer.listen(LAN_UPDATE_PORT, () => {
    log(`Main computer serves update v${VERSION} to counters on the shop network (port ${LAN_UPDATE_PORT}).`);
  });
  const localAppData = join(app.getPath("appData"), "..", "Local");
  const linuxCache = join(app.getPath("home"), ".cache");
  // Package-ready retry (owner Dec 16: main update ke baad counter
  // auto nahi hota): pehli koshish par feed abhi purani version par
  // ho ya download fail ho jaye to package kabhi ready nahi hota
  // tha aur counter hamesha wait karta tha. Ab jab tak package
  // servable na ho, har minute dobara koshish — ready hote hi
  // counter apne agle reconnect/login check par khud update hoga.
  // Mixed shop: main Windows ho ya Linux, counters dono platform
  // ke ho sakte hain — dono package ready rakho (apna updater cache
  // se, doosra feed se ek dafa download). Counter sirf apna
  // platform maangta hai, galat package kabhi nahi jata.
  const ensureOnePackage = async (platform) => {
    if (servablePackage(dir, VERSION, platform)) return true;
    const manifest = await ensureMainUpdatePackage({
      version: VERSION,
      dir,
      platform,
      updaterCacheDirs: platform === "linux"
        ? [
            join(linuxCache, "cash-carry-offline-pos-updater", "pending"),
            join(linuxCache, "Cash & Carry Offline POS-updater", "pending"),
          ]
        : [
            join(localAppData, "cash-carry-offline-pos-updater", "pending"),
            join(localAppData, "Cash & Carry Offline POS-updater", "pending"),
          ],
      feedUrl: "https://cashcarry.asanaipos.com/offline-updates/",
      log,
    });
    if (manifest) {
      log(`Update package v${VERSION} (${platform}) ready for counters on the shop network.`);
      return true;
    }
    return false;
  };
  const ensurePackage = async () => {
    // One platform at a time, after the shop is open: downloading
    // both installers during cold start starved database/Next.
    const win = await ensureOnePackage("win32");
    const linux = await ensureOnePackage("linux");
    return win && linux;
  };
  const packageTimer = setTimeout(() => {
    void ensurePackage().then((ready) => {
      if (ready) return;
      const retry = setInterval(() => {
        void ensurePackage().then((done) => { if (done) clearInterval(retry); });
      }, 600_000);
      if (retry.unref) retry.unref();
    });
  }, 600_000);
  if (packageTimer.unref) packageTimer.unref();
}

function lanUpdatingHtml(version) {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  body{font-family:"Segoe UI",Arial,sans-serif;background:#2b0a0a;color:#fff;display:flex;
  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;
  text-align:center;padding:24px}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#5b0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px}
  h1{margin:0 0 10px;font-size:32px} p{opacity:.88;margin:0 0 8px;font-size:16px}
  .bar{width:420px;max-width:85vw;height:14px;border-radius:999px;background:rgba(255,255,255,.18);
  overflow:hidden;margin:22px 0 10px}
  .fill{height:100%;width:0;background:#f5b301;border-radius:999px;transition:width .3s}
  .pct{font-size:22px;font-weight:700}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Updating counter</h1>
  <p>New version ${version} is coming from the main computer.</p>
  <p>Please wait — the counter will reopen itself. Shop data is safe.</p>
  <div class="bar"><div class="fill" id="fill"></div></div>
  <div class="pct" id="pct">0%</div>
</body></html>`);
}

// Counter: download the newer package from the main computer,
// verify it, install silently and reopen. Returns true when the
// install started. Any failure logs, shows nothing blocking, and
// returns false so the counter keeps selling on its version and
// retries on the next reconnect (5-minute cooldown).
async function lanUpdateFromMain(found) {
  if (lanUpdating || !found?.host) return false;
  if (IS_LINUX && !APPIMAGE_PATH) {
    // .deb counter khud silent update nahi kar sakta; purani
    // version par selling jaari, naya .deb download se lagega.
    log("Counter is a Linux .deb install; LAN silent update skipped (download the new .deb to update).");
    return false;
  }
  if (compareVersions(found.version, VERSION) <= 0) return false;
  if (updateMarkerAction({ marker: readUpdateMarker(), version: VERSION }) === "wait"
      && readUpdateMarker()?.version === found.version) {
    log(`Update v${found.version} already attempted recently; counter opens normally, no update loop.`);
    return false;
  }
  if (Date.now() - lastLanAttemptAt < 5 * 60_000) return false;
  lanUpdating = true;
  lastLanAttemptAt = Date.now();
  let updatingScreenShown = false;
  const prevUrl = mainWindow && !mainWindow.isDestroyed()
    ? mainWindow.webContents.getURL() : "";
  try {
    const manifest = await checkLanUpdate({
      host: found.host, port: found.updatePort || LAN_UPDATE_PORT,
      currentVersion: VERSION, platform: process.platform,
    });
    if (!manifest) {
      lastLanAttemptAt = 0; // package may appear any moment; retry next check
      if (Date.now() - lastPackageWaitLogAt > 60_000) {
        lastPackageWaitLogAt = Date.now();
        log(`Main computer is v${found.version} but its update package is not ready yet; counter will retry.`);
      }
      return false;
    }
    log(`Updating counter v${VERSION} -> v${manifest.version} from the main computer (${found.host}).`);
    updateState = { status: "downloading", percent: 0, version: manifest.version };
    if (mainWindow && !mainWindow.isDestroyed()) {
      updatingScreenShown = true;
      await mainWindow.loadURL(lanUpdatingHtml(manifest.version));
    }
    const installer = await downloadLanUpdate({
      host: found.host, port: found.updatePort || LAN_UPDATE_PORT,
      manifest, destDir: join(DATA_DIR, "updates-download"),
      onProgress: (percent) => {
        updateState = { status: "downloading", percent, version: manifest.version };
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.executeJavaScript(
            `document.getElementById('fill').style.width='${percent}%';` +
            `document.getElementById('pct').textContent='${percent}%';`,
          ).catch(() => {});
        }
      },
    });
    updateState = { status: "installing", percent: 100, version: manifest.version };
    log(`Counter update v${manifest.version} verified; installing silently, app will reopen.`);
    // Silent oneClick install after this app closes (no wizard, no
    // admin prompt, data folder untouched, runAfterFinish reopens).
    writeUpdateMarker(manifest.version);
    if (IS_LINUX) {
      const helperFile = join(DATA_DIR, "update-helper.sh");
      writeFileSync(helperFile, buildUpdateHelperSh({
        pid: process.pid, installer, appImagePath: APPIMAGE_PATH,
      }), { mode: 0o755 });
      const helper = spawn("/bin/sh", [helperFile], {
        detached: true, stdio: "ignore",
      });
      helper.on("error", (e) => log(`Counter update helper: ${e.message}`));
      helper.unref();
    } else {
      const helperFile = join(DATA_DIR, "update-helper.cmd");
      writeFileSync(helperFile, buildUpdateHelperCmd({
        pid: process.pid, installer, exePath: process.execPath,
      }));
      // Black findstr console kabhi nahi (owner Dec 19): helper
      // wscript se bilkul hidden chalta hai, cmd ki kaali window
      // screen par aati hi nahi.
      const vbsFile = join(DATA_DIR, "update-helper-hidden.vbs");
      writeFileSync(vbsFile, buildHiddenHelperVbs(helperFile));
      const helper = spawn("wscript.exe", ["//B", "//Nologo", vbsFile], {
        detached: true, stdio: "ignore", windowsHide: true,
      });
      helper.on("error", (e) => log(`Counter update helper: ${e.message}`));
      helper.unref();
    }
    quitting = true;
    app.quit();
    return true;
  } catch (e) {
    updateState = { status: "error", percent: null, version: null };
    log(`Counter LAN update: ${e.message}`);
    // Timeout recovery (owner Dec 16: update screen phans gayi,
    // app khule): download fail/timeout par counter wapas apni
    // screen par khulta hai — update screen par kabhi atka nahi
    // rehta. 5-minute cooldown ke baad khud dobara koshish hogi.
    if (updatingScreenShown && mainWindow && !mainWindow.isDestroyed()) {
      const backUrl = prevUrl && !prevUrl.startsWith("data:")
        ? prevUrl
        : `http://${found.host}:${found.port || APP_PORT}/login`;
      log("Counter update did not finish; reopening the counter screen.");
      await mainWindow.loadURL(backUrl).catch(() => {});
    }
    return false;
  } finally {
    lanUpdating = false;
  }
}

function syncNow(manual, mode = "selected", opts = {}) {
  // Sync runs on the main computer only (owner Dec 16/17). A
  // computer switched main -> counter still holds its old
  // sync-config.json; it must never push/pull against its stale
  // local database — counters show only the small Sync dot.
  if (currentRole !== "main") return;
  // No address is retired any more (owner Dec 24, 2026
  // reversal) — this check never fires; kept as a guard rail.
  try {
    const cfg = JSON.parse(readFileSync(join(DATA_DIR, "sync-config.json"), "utf8"));
    if (isRetiredSyncServerUrl(cfg?.serverUrl || "")) { retireLegacySyncServer(); return; }
  } catch { /* no config yet */ }
  // Owner Sync OFF (Dec 18, 2026): no sync at all until turned
  // back ON in the Sync popup — manual Sync Now included.
  if (syncSettings().syncEnabled === false) {
    log("[sync] Sync is OFF by owner; skipping.");
    // A manual press must never look like "nothing happened"
    // (owner Dec 24, 2026): stamp the reason where the popup
    // reads it, so the owner sees Sync is OFF instead of a
    // silent no-op with no progress line.
    if (manual) {
      try {
        writeFileSync(join(DATA_DIR, "sync-progress.json"), JSON.stringify({
          at: new Date().toISOString(),
          phase: "error",
          ok: false,
          error: "Sync is OFF. Turn Sync ON in this popup, then press the button again.",
        }, null, 2));
      } catch { /* display only */ }
    }
    return;
  }
  // Settings may have been changed from live since the timer
  // was set: honour fresh auto/interval on every auto run.
  if (!manual) {
    const fresh = syncSettings();
    if (!fresh.autoSync) return;
    // Near-realtime soon-path (owner Dec 24): bypasses ONLY
    // this interval gate — every other gate above and below
    // (role, retired host, Sync OFF, Auto Sync OFF, duplicate
    // guard, config presence) still applies in full.
    if (!opts.soon && lastSyncRunAt && Date.now() - lastSyncRunAt < fresh.intervalMinutes * 60000 - 5000) return;
  }
  if (syncRunning) { log("[sync] already running; skipping duplicate."); return; }
  // No sync config yet = nothing to sync; do not spawn a worker
  // process every interval just to discover that (idle CPU/RAM).
  if (!manual && !existsSync(join(DATA_DIR, "sync-config.json"))) return;
  syncRunning = true;
  const worker = join(RES, "offline", "sync-worker.mjs");
  const script = `import(${JSON.stringify(pathToFileURL(worker).href)}).then(async (m) => {
    const r = await m.runSync({ adminUrl: process.env.OFFLINE_ADMIN_URL, dataDir: process.env.OFFLINE_DATA_HOME, mode: ${JSON.stringify(mode)} });
    console.log(JSON.stringify(r));
  }).catch((e) => { console.error(e.message); process.exit(1); });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: DATA_DIR, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1",
      OFFLINE_DATA_HOME: DATA_DIR,
      OFFLINE_ADMIN_URL: `postgres://postgres@127.0.0.1:${activePgPort()}/cash_carry_offline` },
  });
  let out = "";
  let errTail = "";
  let lastOutAt = Date.now();
  child.stdout.on("data", (d) => { out += d; lastOutAt = Date.now(); });
  child.stderr.on("data", (d) => {
    // Keep the worker's own last error line (owner Dec 28,
    // 2026): when a worker dies hard, the stamp below carries
    // this line onto the screen — the owner reads WHY it
    // stopped, not only that it stopped.
    errTail = (errTail + String(d)).slice(-2000);
    log(`[sync] ${String(d).trim()}`);
  });
  // Worker lifetime (owner Dec 26, 2026): a first upload of a
  // whole shop (74k+ records, one request per record) cannot
  // finish inside the old flat 15-minute kill — the worker was
  // stopped mid-upload and the owner had to guess and press
  // again. The worker now lives while it is making progress:
  // the progress file it rewrites as records move is the
  // heartbeat. It is stopped only after 15 minutes with NO
  // progress update (a truly stuck worker), with a 6-hour
  // hard cap.
  const startedAt = Date.now();
  const killTimer = setInterval(() => {
    let lastBeat = Math.max(startedAt, lastOutAt);
    try {
      const p = JSON.parse(readFileSync(join(DATA_DIR, "sync-progress.json"), "utf8"));
      const t = new Date(p.at).getTime();
      if (Number.isFinite(t) && t > lastBeat) lastBeat = t;
    } catch { /* no heartbeat file yet — the start time stands */ }
    const idleMs = Date.now() - lastBeat;
    const totalMs = Date.now() - startedAt;
    if (idleMs > 15 * 60_000 || totalMs > 6 * 60 * 60_000) {
      log(`[sync] worker stopped (no progress for ${Math.round(idleMs / 60000)} min; import resumes next sync).`);
      try { child.kill(); } catch { /* already gone */ }
    }
  }, 60_000);
  child.on("close", (code) => {
    clearInterval(killTimer);
    syncRunning = false;
    lastSyncRunAt = Date.now();
    installMenu();
    log(`[sync] ${out.trim()}`);
    // Owner Dec 24, 2026: a worker that died before finishing
    // (bad exit, no result line) used to fail silently — the
    // popup showed no progress line, no error, no movement, and
    // the owner could not tell anything had been pressed. Stamp
    // the failure into the progress file so the popup shows it.
    let parsed = null;
    try { parsed = JSON.parse(out.trim().split("\n").pop()); } catch { /* no result line */ }
    if (!parsed || code !== 0) {
      try {
        const lastErrLine = errTail
          .split("\n").map((x) => x.trim()).filter(Boolean).pop();
        writeFileSync(join(DATA_DIR, "sync-progress.json"), JSON.stringify({
          at: new Date().toISOString(),
          phase: "error",
          ok: false,
          error: `The sync worker stopped before finishing${lastErrLine ? ` — ${lastErrLine}` : ""}. Press the sync button again — nothing was lost, unsynced work stays on this computer.`,
        }, null, 2));
      } catch { /* display only */ }
    }
    if (manual && !opts.quiet) {
      let msg = "Sync complete.";
      try {
        const r = JSON.parse(out.trim().split("\n").pop());
        msg = r.ok && r.importMode === "upload-first"
          ? "Upload complete — this computer's data is now on the live server (Offline to Online). Nothing was imported."
          : r.ok && r.importMode === "resend"
          ? "Send Again complete — the missing data is now on the live server and the counts check matches."
          : r.ok
          ? `Sync complete (${r.importMode || "delta"}). Imported/updated: ${r.pulled ?? 0}. Pending bills: ${r.pending ?? 0}.`
          : r.reason === "still-missing-on-live"
            ? "Some data is still only on this computer — open the Sync popup to see the Offline vs Live check, then press Send Again."
          : r.reason === "push-stopped" || r.reason === "still-waiting" || r.reason === "records-parked"
            ? `Sync did not finish: ${r.pending ?? 0} record(s) still waiting — press Send Again in the Sync popup to send them. Nothing was lost.`
          : r.reason === "upload-incomplete"
            ? `Upload part-done: ${r.pending ?? 0} item(s) still waiting — press Send Again (Offline to Online) to finish. Nothing was imported.`
          : r.reason === "bills-pending" || r.reason === "stock-waiting-for-pending"
            ? `Sync done. Stock quantities will refresh after the pending bills/work (${r.pending ?? 0}) sync. Nothing is lost.`
            : r.reason === "waiting-import-choice"
              ? "Nothing imported yet. Press Sync in the top header and choose Sync Now, Import All, or Full Everything."
              : r.reason === "worker-error"
                ? `Sync stopped: ${r.error || "the sync worker hit an error"}. Nothing was lost — press the sync button again to resume.`
                : "Sync is not connected yet — press Sync in the top header and sign in with the live owner account.";
      } catch { msg = "Sync could not run — please check the internet connection. Bills are safe and sync will retry."; }
      dialog.showMessageBox({ message: msg });
    }
  });
}

const SYNC_SETTINGS_FILE = () => join(DATA_DIR, "sync-settings.json");
let syncTimer = null;
let lastSyncRunAt = null;
// Category ids mirror offline/sync-categories.mjs (the worker's
// canonical definition); a parity test pins the two lists equal.
const SYNC_CATEGORY_IDS = [
  "products", "stock", "customers", "suppliers", "sales",
  "purchases", "money", "users", "settings", "held",
];
function normalizeSyncCategories(raw) {
  const out = {};
  for (const id of SYNC_CATEGORY_IDS) {
    const v = raw && typeof raw === "object" ? raw[id] : null;
    out[id] = {
      pull: !v || typeof v !== "object" ? true : v.pull !== false,
      push: !v || typeof v !== "object" ? true : v.push !== false,
    };
  }
  return out;
}
function syncSettings() {
  try {
    const raw = JSON.parse(readFileSync(SYNC_SETTINGS_FILE(), "utf8"));
    return {
      syncEnabled: raw.syncEnabled !== false,
      autoSync: raw.autoSync !== false,
      intervalMinutes: [1,5,10,15,30,60,120,360,720,1440].includes(raw.intervalMinutes) ? raw.intervalMinutes : 5,
      categories: normalizeSyncCategories(raw.categories),
      updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : null,
    };
  } catch {
    return {
      syncEnabled: true, autoSync: true, intervalMinutes: 5,
      categories: normalizeSyncCategories(null),
      updatedAt: null,
    };
  }
}
function saveSyncSettings(next, opts) {
  // Newer change wins live <-> offline (owner Dec 22): every
  // owner change stamps updatedAt so the other side adopts it.
  const stamped = opts?.stamp === false
    ? next
    : { ...next, updatedAt: new Date().toISOString() };
  writeFileSync(SYNC_SETTINGS_FILE(), JSON.stringify(stamped, null, 2));
  scheduleSync();
  installMenu();
}
function scheduleSync() {
  if (syncTimer) clearInterval(syncTimer);
  const s = syncSettings();
  startSyncWatcher();
  if (s.syncEnabled === false || !s.autoSync) return;
  syncTimer = setInterval(() => syncNow(false, "auto"), s.intervalMinutes * 60 * 1000);
}

// Near-realtime sync (owner Dec 24, 2026: live change offline
// mein foran, offline change live par foran). A light watcher
// polls the local outbox pending count every WATCH_POLL_MS via
// the bundled psql (a count query only — punching is never
// touched, and the sync itself still runs in the separate
// worker process syncNow spawns). A changed count with rows
// waiting schedules ONE auto run after the debounce; with
// nothing pending, a light auto delta run still fires every
// ~30s while Auto Sync is ON so live-side changes arrive in
// seconds. Mode is always "auto": the first import never runs
// from here and Upload First Time stays manual-only.
let syncWatcherTimer = null;
let lastSeenPending = null;
let syncDebounceTimer = null;
let lastDeltaActivityAt = 0;
function syncNowSoon() {
  syncNow(false, "auto", { soon: true });
}
function readPendingOutboxCount() {
  return new Promise((resolveCount) => {
    const ctl = pgCtlPath();
    if (!ctl) return resolveCount(null);
    const psql = join(ctl, "..", IS_WINDOWS ? "psql.exe" : "psql");
    if (!existsSync(psql)) return resolveCount(null);
    let out = "";
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolveCount(v); } };
    try {
      const child = spawn(psql, [
        "-h", "127.0.0.1", "-p", String(activePgPort()),
        "-d", "cash_carry_offline", "-t", "-A",
        "-c", "SELECT count(*) FROM offline_outbox WHERE synced_at IS NULL AND parked_at IS NULL",
      ], { windowsHide: true });
      const killer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done(null); }, 5000);
      child.stdout.on("data", (d) => (out += d));
      child.on("error", () => { clearTimeout(killer); done(null); });
      child.on("close", () => {
        clearTimeout(killer);
        const n = Number(out.trim());
        done(Number.isFinite(n) && out.trim() !== "" ? n : null);
      });
    } catch { done(null); }
  });
}
async function syncWatcherTick() {
  const s = syncSettings();
  const gateOpenNow = watcherGateOpen({
    role: currentRole,
    syncEnabled: s.syncEnabled,
    autoSync: s.autoSync,
    configured: existsSync(join(DATA_DIR, "sync-config.json")),
    running: syncRunning,
  });
  if (!gateOpenNow) {
    if (syncDebounceTimer) { clearTimeout(syncDebounceTimer); syncDebounceTimer = null; }
    return;
  }
  const now = Date.now();
  if (deltaDue({ now, lastActivityAt: Math.max(lastDeltaActivityAt, lastSyncRunAt || 0) })) {
    lastDeltaActivityAt = now;
    syncNowSoon();
    return;
  }
  const count = await readPendingOutboxCount();
  if (count === null) return;
  if (pendingChanged(lastSeenPending, count) && !syncDebounceTimer) {
    syncDebounceTimer = setTimeout(() => {
      syncDebounceTimer = null;
      lastDeltaActivityAt = Date.now();
      syncNowSoon();
    }, WATCH_DEBOUNCE_MS);
  }
  lastSeenPending = count;
}
function startSyncWatcher() {
  if (syncWatcherTimer) return;
  // Freeze safety (owner Dec 24 verify): tick async hai, pending
  // count alag psql process se 5s kill-timeout ke sath aata hai,
  // aur asal sync hamesha alag child process mein chalta hai —
  // watcher kabhi main/renderer ko block nahi kar sakta. Timer
  // unref'd hai taake ye akele process ko zinda na rakhe.
  syncWatcherTimer = setInterval(() => { void syncWatcherTick(); }, WATCH_POLL_MS);
  if (syncWatcherTimer.unref) syncWatcherTimer.unref();
}

// Per-system folders (owner Dec 15): Backup/<system>/Daily/... and
// Counters/<system>/status.json on the main computer. The logic
// lives in offline/backup.mjs (unit-tested); load it once here.
let backupModulePromise = null;
function backupModule() {
  if (!backupModulePromise) {
    backupModulePromise = import(pathToFileURL(join(RES, "offline", "backup.mjs")).href);
  }
  return backupModulePromise;
}
function lastBackupLabel() {
  try {
    const status = JSON.parse(readFileSync(join(DATA_DIR, "Backup", "backup-status.json"), "utf8"));
    if (status.lastBackupAt) {
      return `Last Backup: ${new Date(status.lastBackupAt).toLocaleString()}`;
    }
  } catch { /* no backup yet */ }
  return "Last Backup: not yet";
}
function backupNow() {
  const script = join(RES, "offline", "backup.mjs");
  const child = spawn(process.execPath, [script], {
    cwd: DATA_DIR, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1",
      OFFLINE_HOME_DIR: DATA_DIR,
      ...(pgBinDir() ? { OFFLINE_PG_BIN: pgBinDir() } : {}),
      OFFLINE_PG_PORT: String(activePgPort()) },
  });
  let out = "";
  child.stdout.on("data", (d) => { out += d; log(String(d).trimEnd()); });
  child.stderr.on("data", (d) => log(`[backup] ${String(d).trim()}`));
  child.on("close", (code) => {
    installMenu();
    dialog.showMessageBox({
      message: code === 0
        ? "Backup saved. Each system has its own named folder inside the Backup folder."
        : "Backup could not finish. Please check the main computer is on and try again.",
    });
  });
}

function openSyncPopup() {
  // Menu/tray Sync only opens the options popup (owner Dec 22);
  // importing starts from the explicit buttons inside it.
  showMainWindow();
  mainWindow?.webContents.send("offline:open-sync");
}

function installMenu() {
  const s = syncSettings();
  const nextIn = s.autoSync && lastSyncRunAt
    ? Math.max(0, Math.round((lastSyncRunAt + s.intervalMinutes * 60000 - Date.now()) / 60000))
    : null;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: "POS", submenu: [
      { label: `Version ${VERSION}`, enabled: false },
      { label: "Check for Updates", click: () => checkForUpdates(true) },
      { label: "Sync Options…", click: () => openSyncPopup() },
      { type: "separator" },
      { label: lastBackupLabel(), enabled: false },
      { label: "Backup Now", click: () => backupNow() },
      { label: "Open Backup Folder", click: () => {
          mkdirSync(join(DATA_DIR, "Backup"), { recursive: true });
          shell.openPath(join(DATA_DIR, "Backup"));
        } },
      { label: "Open Counters Folder", click: () => {
          mkdirSync(join(DATA_DIR, "Counters"), { recursive: true });
          shell.openPath(join(DATA_DIR, "Counters"));
        } },
      { label: s.autoSync ? `Auto Sync: ON (every ${s.intervalMinutes} min${nextIn !== null ? `, next in ~${nextIn} min` : ""})` : "Auto Sync: OFF",
        click: () => saveSyncSettings({ ...s, autoSync: !s.autoSync }) },
      { label: "Auto Sync Interval", submenu: [1,5,10,15,30,60,120,360,720,1440].map((m) => ({
          label: `${m} minutes`, type: "radio", checked: s.intervalMinutes === m,
          click: () => saveSyncSettings({ ...s, intervalMinutes: m }),
        })) },
      { type: "separator" },
      { label: "Computer Role", submenu: [
        { label: "Main computer (owner)", type: "radio",
          checked: currentRole === "main",
          click: () => changeRole("main") },
        { label: "Counter (finds main automatically)", type: "radio",
          checked: currentRole === "counter",
          click: () => changeRole("counter") },
      ]},
      { type: "separator" },
      { label: "Exit", click: () => { quitting = true; app.quit(); } },
    ]},
  ]));
}


// Owner architecture Dec 15: ONE main (owner) computer runs the
// server and database; every counter connects to it over the shop
// network and holds no shop data of its own. First run asks once —
// Main computer or Counter — and the choice is saved in
// %APPDATA%\CashCarryOfflinePOS\offline-role.json (changeable later
// from POS > Computer Role). Counters find the main computer by
// themselves (UDP broadcast discovery); nobody types an IP address.
// If the main computer is off or the owner account is not logged in
// there, counters show the professional "Main server is off" screen
// and reconnect automatically the moment it is ready.
const ROLE_FILE = () => join(DATA_DIR, "offline-role.json");
// Device identity (audit Dec 18): deviceId ki alag choti file
// jo uninstall kabhi delete nahi karta (installer.nsh sirf role
// file saaf karta hai). Uninstall + reinstall par bhi yehi
// computer rehta hai — owner disconnect bypass nahi hoga.
const DEVICE_IDENTITY_FILE = () => join(DATA_DIR, DEVICE_IDENTITY_FILE_NAME);

function readRawRoleConfig() {
  try { return readFileSync(ROLE_FILE(), "utf8"); } catch { return null; }
}
function readRawDeviceIdentity() {
  try { return readFileSync(DEVICE_IDENTITY_FILE(), "utf8"); } catch { return null; }
}
function writeDeviceIdentity(deviceId) {
  const identity = deviceIdentityFor(deviceId);
  if (!identity) return;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(DEVICE_IDENTITY_FILE(), JSON.stringify(identity, null, 2), { mode: 0o600 });
  } catch { /* best effort; role file still carries the id */ }
}
// Existing config for role choice/reset: role file, with the
// identity file as deviceId fallback (role file deleted by an
// uninstall still yields the same deviceId, never a role).
function existingConfigRaw() {
  const merged = mergeDeviceIdentity(readRawRoleConfig(), readRawDeviceIdentity());
  return merged ? JSON.stringify(merged) : null;
}

function readRoleConfig() {
  const cfg = mergeDeviceIdentity(readRawRoleConfig(), readRawDeviceIdentity());
  return cfg && (cfg.role === "main" || cfg.role === "counter") ? cfg : null;
}

function saveRoleConfig(cfg) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(ROLE_FILE(), JSON.stringify(cfg, null, 2));
  // Identity file hamesha role file ke saath sync rakho.
  if (cfg?.deviceId) writeDeviceIdentity(cfg.deviceId);
}

function changeRole(role) {
  if (role === currentRole) return;
  // C8: deviceId survives every role switch — a fresh id would
  // walk past an owner disconnect on the main computer.
  saveRoleConfig(roleConfigFor(role, existingConfigRaw(), randomUUID));
  log(`Computer role changed to ${role}; restarting.`);
  stopCounterLoop();
  stopAll();
  app.relaunch();
  app.exit(0);
}

ipcMain.handle("offline:choose-role", (_event, role) => {
  if (role !== "main" && role !== "counter") return false;
  // Keep the counter device id across role resets so this computer
  // keeps its own Counter folder/name on the main computer (C8).
  saveRoleConfig(roleConfigFor(role, existingConfigRaw(), randomUUID));
  currentRole = role;
  log(`First run: this computer is the ${role}.`);
  stopCounterLoop();
  transitioning = true;
  if (mainWindow) { mainWindow.close(); mainWindow = null; }
  transitioning = false;
  boot().catch((e) => log(`Boot after role choice: ${e.message}`));
  return true;
});

// Back / reset role (owner Dec 16: counter screen par back/retry
// nahi, app reopen par wahi phansi screen — kabhi na). From the
// waiting screen the user can always go back to the Main/Counter
// choice; shop data is never touched.
ipcMain.handle("offline:reset-role", async () => {
  saveRoleConfig(resetRoleConfig(existingConfigRaw()));
  // Purana counter loop yahin khatam: setup screen par stale
  // loop kabhi hijack nahi karega (audit Dec 18).
  stopCounterLoop();
  currentRole = null;
  log("Computer role reset from the waiting screen; showing Main/Counter choice.");
  transitioning = true;
  if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.close(); mainWindow = null; }
  transitioning = false;
  await bootSetup().catch((e) => log(`Role reset: ${e.message}`));
  return true;
});

ipcMain.handle("offline:counter-retry", async () => {
  log("Retry pressed on the counter waiting screen.");
  if (counterRetryNow) await counterRetryNow();
  return true;
});

// Manual main IP fallback (owner Dec 16: "easy pakka counter
// connect, screen se set manual main select/IP, test connection,
// clear status, khapta na"). Auto discovery pehle; na mile to
// owner main computer ka IP likh kar test kare — status saaf.
ipcMain.handle("offline:counter-status", () => ({
  role: currentRole,
  connectedHost: counterConnectedHost,
  savedMainIp: counterSavedMainIp,
}));
ipcMain.handle("offline:connected-systems", (event) => {
  if (!localAppSenderOk(event)) return { role: currentRole, main: null, systems: [] };
  return connectedSystemsNow();
});
ipcMain.handle("offline:set-counter-access", (event, key, allowed) => {
  if (!localAppSenderOk(event) || currentRole !== "main") {
    return { ok: false, error: "Connect or disconnect a counter from the main computer app." };
  }
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return { ok: false, error: "Counter not found. Please refresh the list." };
  const before = connectedSystemsNow().systems.find((x) => x.key === cleanKey);
  const store = setAccess(
    readCounterAccess(), cleanKey, allowed === true, before?.name,
    new Date(), before?.address || null,
  );
  writeCounterAccess(store);
  log(allowed === true
    ? `Counter connected from main computer: ${before?.name || cleanKey}.`
    : `Counter disconnected from main computer: ${before?.name || cleanKey}. Its screen will show Main server disconnected.`);
  return { ok: true, ...connectedSystemsNow() };
});
ipcMain.handle("offline:set-manual-main", async (_event, ip) => {
  const clean = String(ip || "").trim();
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(clean) ||
      clean.split(".").some((n) => Number(n) > 255)) {
    return { ok: false, status: "Enter a correct IP address, for example 192.168.1.8" };
  }
  if (!counterSetManualMain) return { ok: false, status: "Counter screen is not ready. Please try again." };
  return counterSetManualMain(clean);
});

function setupHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box} body{font-family:"Segoe UI",Arial,sans-serif;background:#3d0f0f;color:#fff;
  margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:32px}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:14px}
  h1{margin:0 0 6px;font-size:30px} .sub{opacity:.75;margin:0 0 28px;font-size:15px}
  .cards{display:flex;gap:18px;flex-wrap:wrap;justify-content:center}
  button.card{width:300px;text-align:left;background:#fff;color:#12351f;border:0;border-radius:18px;
  padding:24px;cursor:pointer;box-shadow:0 12px 32px rgba(0,0,0,.35)}
  button.card:hover{outline:3px solid #f5b301}
  .card h2{margin:0 0 8px;font-size:21px} .card p{margin:0;font-size:14px;line-height:1.55;color:#3c5a47}
  .tag{display:inline-block;background:#e7f6ec;color:#14713a;font-weight:700;font-size:12px;
  border-radius:999px;padding:3px 10px;margin-bottom:12px}
  .note{opacity:.6;font-size:13px;margin-top:26px}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Cash &amp; Carry Offline POS</h1>
  <p class="sub">How will this computer be used?</p>
  <div class="cards">
    <button class="card" onclick="window.offlineSetup.chooseRole('main')">
      <span class="tag">OWNER COMPUTER</span>
      <h2>Main computer</h2>
      <p>This computer holds all shop data and serves every counter.
      Choose this on the owner computer only.</p>
    </button>
    <button class="card" onclick="window.offlineSetup.chooseRole('counter')">
      <span class="tag">COUNTER</span>
      <h2>Counter</h2>
      <p>This computer connects to the main computer automatically.
      No address to type and no separate data on this computer.</p>
    </button>
  </div>
  <p class="note">Shop data on this computer stays safe. You can change this later from POS &gt; Computer Role.</p>
</body></html>`);
}

async function bootSetup() {
  stopCounterLoop();
  currentRole = null;
  mainWindow = new BrowserWindow({
    width: 860, height: 620, resizable: false, autoHideMenuBar: true,
    title: `Cash & Carry Offline POS v${VERSION}`, icon: APP_ICON, backgroundColor: "#3d0f0f", show: true,
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  installMenu();
  // Setup window band karne par app windowless tray mein gaib
  // nahi hogi (audit Dec 18): tray mein warm rahegi (tray na ho
  // to minimize), shortcut/tray click se wapas khulegi.
  keepWarmOnClose(mainWindow);
  installTray();
  installRendererRecovery(mainWindow, "Setup", async () => {
    await loadUrlTimeout(mainWindow, setupHtml(), 5_000).catch(() => {});
  });
  showWhenReady(mainWindow);
  await mainWindow.loadURL(setupHtml());
}

// Main computer: answer counter discovery broadcasts on the shop
// network. The reply carries this computer's LAN address and whether
// the owner account is logged in yet.
function startDiscoveryResponder() {
  const lastRecorded = new Map();
  const onMessage = (sock) => async (msg, rinfo) => {
    const request = decodeDiscoverRequest(msg);
    if (!request) return;
    const host = chooseReplyHost(os.networkInterfaces(), rinfo.address);
    const seenKey = request.deviceId || request.hostname || rinfo.address;
    seenCounters.set(seenKey, {
      hostname: request.hostname, address: rinfo.address,
      version: request.version, lastSeenAt: Date.now(),
      account: request.account || null,
    });
    let accessStore = readCounterAccess();
    const disconnected = isBlocked(accessStore, seenKey);
    if (disconnected) {
      const updated = recordBlockedAddress(accessStore, seenKey, rinfo.address);
      if (updated !== accessStore) {
        accessStore = updated;
        try { writeCounterAccess(updated); } catch { /* gate also reads registry */ }
      }
    }
    let counterName = null;
    try {
      const backup = await backupModule();
      const key = request.deviceId || request.hostname || rinfo.address;
      if (Date.now() - (lastRecorded.get(key) || 0) > 60_000 || !lastRecorded.has(key)) {
        lastRecorded.set(key, Date.now());
        counterName = backup.assignCounter(DATA_DIR, {
          deviceId: request.deviceId, hostname: request.hostname,
          address: rinfo.address, version: request.version, ownerReady,
        });
      } else {
        try {
          const registry = JSON.parse(readFileSync(join(DATA_DIR, "Counters", "registry.json"), "utf8"));
          counterName = registry.counters?.[key]?.name || null;
        } catch { counterName = null; }
      }
    } catch (e) {
      log(`Counter folder record: ${e.message}`);
    }
    const reply = encodeMainReply({
      host, port: APP_PORT, ownerReady, counterName, disconnected,
      version: VERSION, updatePort: LAN_UPDATE_PORT,
      // Shop license summary (owner Dec 31, 2026): evaluated
      // read-only here — answering discovery must never start
      // this machine's trial clock as a side effect.
      license: evaluateLicense(readLicenseState(), {
        now: Date.now(),
        machineCode: licenseMachineCode(),
      }),
    });
    sock.send(reply, rinfo.port, rinfo.address, () => {});
  };
  // Har adapter par alag socket (owner Dec 16: wire connect phir
  // bhi Main off) — Windows ek wildcard socket par broadcast sirf
  // ek interface se de sakta hai. Wire baad mein lage ya Wi-Fi
  // reconnect ho to 30s mein naya socket khud ban jata hai.
  const refresh = () => {
    const addresses = localIpv4Addresses(os.networkInterfaces());
    // Wildcard socket hamesha (owner Dec 16 main login phir bhi
    // Main off): Windows par broadcast packet sirf wildcard bind
    // ko milta hai, per-interface bind ko nahi — dono rakho.
    for (const address of ["0.0.0.0", ...addresses]) {
      if (discoverySockets.has(address)) continue;
      const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
      discoverySockets.set(address, sock);
      sock.on("error", (e) => {
        log(`Discovery responder ${address}: ${e.message}`);
        discoverySockets.delete(address);
        try { sock.close(); } catch { /* already closed */ }
      });
      sock.on("message", onMessage(sock));
      sock.bind(DISCOVERY_PORT, address, () => {
        try { sock.setBroadcast(true); } catch { /* best effort */ }
        log(`Main computer is discoverable on ${address} (UDP ${DISCOVERY_PORT}).`);
      });
    }
    for (const [address, sock] of discoverySockets) {
      if (address !== "0.0.0.0" && !addresses.includes(address)) {
        discoverySockets.delete(address);
        try { sock.close(); } catch { /* already closed */ }
      }
    }
  };
  refresh();
  setInterval(refresh, 30_000).unref?.();
}

// Counter: find the main computer by itself — nobody types an IP.
// Broadcast first; if the router drops broadcast between Wi-Fi
// clients (owner Dec 16: same Wi-Fi, counter never found main),
// also ask every address in the counter's own subnet directly and
// the last known main address. Resolves null when no main answers.
function discoverMain(cfg = {}, timeoutMs = 6000, sweep = true, exactHost = null) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: "udp4", reuseAddr: true });
    let done = false;
    const timers = [];
    const finish = (value) => {
      if (done) return;
      done = true;
      for (const t of timers) clearTimeout(t);
      try { sock.close(); } catch { /* already closed */ }
      resolve(value);
    };
    sock.on("error", () => finish(null));
    sock.on("message", (msg, rinfo) => {
      if (exactHost && rinfo.address !== exactHost) return;
      const found = decodeMainReply(msg, rinfo.address);
      if (found && (!exactHost || found.host === exactHost)) finish(found);
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch { /* best effort */ }
      const packet = encodeDiscoverRequest({
        deviceId: cfg.deviceId, hostname: os.hostname(), version: VERSION,
        account: counterAccountState,
      });
      const send = (target) => {
        if (!done) sock.send(packet, DISCOVERY_PORT, target, () => {});
      };
      if (exactHost) { send(exactHost); return; }
      const interfaces = os.networkInterfaces();
      for (const target of broadcastTargets(interfaces)) send(target);
      if (cfg.mainHost) send(cfg.mainHost);
      if (sweep) {
        // Direct subnet sweep, chunked so the Wi-Fi is not flooded.
        // Starts after a short broadcast-only wait so the normal
        // case stays exactly as quiet as before.
        const targets = unicastTargets(interfaces);
        timers.push(setTimeout(() => {
          let i = 0;
          const chunk = () => {
            if (done) return;
            for (let n = 0; n < 128 && i < targets.length; n++, i++) send(targets[i]);
            if (i < targets.length) timers.push(setTimeout(chunk, 50));
          };
          chunk();
        }, 700));
      }
    });
    timers.push(setTimeout(() => finish(null), timeoutMs));
  });
}

// Smooth loading, no flash (owner Dec 16: counter login screen
// flash jhatka phir main off). Pehle ye loading screen, main mil
// jaye to seedha POS; main off sirf pehli check fail par.
function mainServerLoadingHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  body{font-family:"Segoe UI",Arial,sans-serif;background:#3d0f0f;color:#fff;display:flex;
  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px}
  h1{margin:0 0 10px;font-size:30px} p{opacity:.85;margin:0;font-size:16px}
  .spin{width:34px;height:34px;border-radius:50%;border:4px solid rgba(255,255,255,.25);
  border-top-color:#f5b301;margin-top:26px;animation:r 0.9s linear infinite}
  @keyframes r{to{transform:rotate(360deg)}}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Cash &amp; Carry Offline POS</h1>
  <p>Connecting to the main computer…</p>
  <div class="spin"></div>
</body></html>`);
}

function mainServerOffHtml(savedIp = "") {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  body{font-family:"Segoe UI",Arial,sans-serif;background:#3d0f0f;color:#fff;display:flex;
  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;
  text-align:center;padding:24px}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px}
  h1{margin:0 0 10px;font-size:34px} p{opacity:.85;margin:0 0 8px;font-size:16px}
  .wait{opacity:.6;font-size:13px}
  .row{display:flex;gap:12px;margin-top:28px;flex-wrap:wrap;justify-content:center}
  button{border-radius:999px;padding:12px 28px;font-size:15px;cursor:pointer;border:0}
  .retry{background:#f5b301;color:#3d0f0f;font-weight:800}
  .ghost{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5)}
  .manual{margin-top:30px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);
  border-radius:16px;padding:18px 20px;max-width:520px;width:100%}
  .manual h2{margin:0 0 6px;font-size:17px}.manual p{font-size:13px;opacity:.8}
  .manual .line{display:flex;gap:10px;margin-top:12px}
  .manual input{flex:1;border-radius:999px;border:0;padding:12px 18px;font-size:16px;text-align:center}
  #status{margin-top:12px;font-size:14px;font-weight:700;min-height:20px}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Main server is off</h1>
  <p>Please switch on the main (owner) computer and log in to the owner account.</p>
  <p class="wait">Status: waiting for the main computer. This counter checks automatically every 3 seconds.</p>
  <div class="row">
    <button class="retry" onclick="retryNow(this)">Retry connection</button>
    <button class="ghost" onclick="window.offlineSetup.resetRole()">Back — change computer role</button>
    <button class="ghost" onclick="window.offlineSetup.checkUpdate()">Check for update</button>
  </div>
  <div class="manual">
    <h2>Main computer not found automatically?</h2>
    <p>Enter the main computer IP address and test it. You can find the IP on the main computer in
    Settings &gt; Network, for example 192.168.1.8</p>
    ${savedIp ? `<div class="line"><button class="retry" style="flex:1" onclick="connectSaved(this)">Connect to saved main computer (${savedIp})</button></div>` : ""}
    <div class="line">
      <input id="ip" inputmode="decimal" placeholder="192.168.1.8" value="${savedIp}">
      <button id="testBtn" class="retry" onclick="testMain(this)">Test &amp; Connect</button>
    </div>
    <div id="status"></div>
  </div>
  <script>
    async function retryNow(btn){
      var st=document.getElementById('status');
      btn.textContent='Connecting…'; st.textContent='Status: checking the main computer now…';
      try{ await window.offlineSetup.counterRetry(); st.textContent='Status: check complete. Automatic checking is still ON.'; }
      catch(e){ st.textContent='Status: check could not be completed. Automatic checking is still ON.'; }
      btn.textContent='Retry connection';
    }
    async function connectSaved(btn){
      document.getElementById('ip').value='${savedIp}';
      await testMain(btn);
    }
    async function testMain(btn){
      var label=btn.textContent; var ip=document.getElementById('ip').value.trim();
      var st=document.getElementById('status');
      btn.textContent='Testing…'; st.textContent='Checking the main computer…';
      try{
        var r=await window.offlineSetup.setManualMain(ip);
        st.textContent=r&&r.status?r.status:'Check complete.';
      }catch(e){ st.textContent='Check could not be completed. Please try again.'; }
      btn.textContent=label;
    }
    document.getElementById('ip').addEventListener('keydown',function(e){
      if(e.key==='Enter'){ e.preventDefault(); testMain(document.getElementById('testBtn')); }
    });
  </script>
</body></html>`);
}

// Owner ne main computer se is counter ko disconnect kiya
// (Dec 17): screen par saaf likha aaye, POS use na ho, aur main
// se dobara Connect karte hi counter khud wapas khul jaye.
function mainServerDisconnectedHtml(counterName = "") {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  body{font-family:"Segoe UI",Arial,sans-serif;background:#3d0f0f;color:#fff;display:flex;
  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;
  text-align:center;padding:24px}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px}
  h1{margin:0 0 10px;font-size:34px} p{opacity:.85;margin:0 0 8px;font-size:16px;max-width:560px}
  .wait{opacity:.6;font-size:13px}
  .row{display:flex;gap:12px;margin-top:28px;flex-wrap:wrap;justify-content:center}
  button{border-radius:999px;padding:12px 28px;font-size:15px;cursor:pointer;border:0}
  .retry{background:#f5b301;color:#3d0f0f;font-weight:800}
  .ghost{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5)}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Main server disconnected</h1>
  <p>${counterName ? `${counterName} has` : "This counter has"} been disconnected from the main server.
  The POS cannot be used on this counter until the owner connects it again
  from the main computer (Counter History &gt; Connected Systems &gt; Connect).</p>
  <p class="wait">Your bill and shop data are safe. This counter checks automatically every few seconds and will open by itself when connected again.</p>
  <div class="row">
    <button class="retry" onclick="window.offlineSetup.counterRetry()">Retry connection</button>
    <button class="ghost" onclick="window.offlineSetup.resetRole()">Back — change computer role</button>
  </div>
</body></html>`);
}

// Main computer band / network se gayab (owner Dec 23, 2026):
// counter POS khula ho aur main band ho jaye to ye popup screen
// aati hai — POS use nahi hoga, draft is counter par safe hai,
// aur main wapas aate hi POS khud khul jayega (loop reload).
// Owner ke explicit disconnect wali screen se alag hai: wahan
// wajah owner ka Connect/Disconnect hai, yahan main ka band hona.
function mainComputerDisconnectedHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
<html><head><meta charset="utf-8"><style>
  body{font-family:"Segoe UI",Arial,sans-serif;background:#3d0f0f;color:#fff;display:flex;
  flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;
  text-align:center;padding:24px}
  .badge{width:64px;height:64px;border-radius:16px;background:#f5b301;color:#3d0f0f;font-weight:800;
  font-size:26px;display:flex;align-items:center;justify-content:center;margin-bottom:16px}
  h1{margin:0 0 10px;font-size:34px} p{opacity:.85;margin:0 0 8px;font-size:16px;max-width:560px}
  .wait{opacity:.6;font-size:13px}
  .row{display:flex;gap:12px;margin-top:28px;flex-wrap:wrap;justify-content:center}
  button{border-radius:999px;padding:12px 28px;font-size:15px;cursor:pointer;border:0}
  .retry{background:#f5b301;color:#3d0f0f;font-weight:800}
  .ghost{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5)}
</style></head><body>
  <div class="badge">AK</div>
  <h1>Main computer disconnected</h1>
  <p>Your main computer is switched off or disconnected. The POS cannot be used on this counter
  until the main computer is back on and the owner account is logged in there.</p>
  <p class="wait">Your current bill is saved on this counter and will come back by itself.
  This counter checks automatically every few seconds and will open by itself when the main computer connects again.</p>
  <div class="row">
    <button class="retry" onclick="window.offlineSetup.counterRetry()">Retry connection</button>
    <button class="ghost" onclick="window.offlineSetup.resetRole()">Back — change computer role</button>
  </div>
</body></html>`);
}

function probeMain(host, port) {
  return new Promise((resolve) => {
    // /api/health halka hai (no DB, no page render): /login probe
    // cold start par page render queue kar ke khulna slow karta tha.
    const req = http.get({ host, port, path: "/api/health", timeout: 3000 }, (res) => {
      res.resume();
      resolve(!!(res.statusCode && res.statusCode < 500));
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => { req.destroy(); resolve(false); });
  });
}

function loadUrlTimeout(win, url, timeoutMs = 12_000) {
  return Promise.race([
    win.loadURL(url),
    new Promise((_, reject) => setTimeout(
      () => reject(new Error(`Page load timed out after ${Math.round(timeoutMs / 1000)} seconds: ${url}`)),
      timeoutMs,
    )),
  ]);
}

async function bootCounter(cfg) {
  startCounterPrinter();
  // Ek hi counter loop zinda rahega: purana cancel, naya
  // generation token is loop ki pehchan hai (audit Dec 18).
  stopCounterLoop();
  const loopGeneration = counterLoopGeneration.next();
  const loopStale = () => !counterLoopGeneration.isCurrent(loopGeneration);
  if (!cfg.deviceId) {
    cfg = { ...cfg, deviceId: randomUUID() };
    saveRoleConfig(cfg);
  }
  mainWindow = new BrowserWindow({
    width: 1400, height: 900, autoHideMenuBar: true,
    title: `Cash & Carry Offline POS v${VERSION}`, icon: APP_ICON, backgroundColor: "#3d0f0f", show: true,
    webPreferences: {
      nodeIntegration: false, contextIsolation: true,
      preload: join(__dirname, "preload.cjs"),
      // Pehla tab (Counter) apni alag session partition par.
      partition: partitionFor(PRIMARY_TAB_ID),
    },
  });
  mainWindow.maximize();
  // Window foran branded loading ke saath (deep research
  // Dec 19): show:false + dark background slow PC par kaali
  // screen lagti thi. Ab click par AK loading foran dikhta
  // hai, main dhoondna peeche chalta rehta hai.
  void mainWindow.loadURL(mainServerLoadingHtml()).catch(() => {});
  installMenu();
  keepWarmOnClose(mainWindow);
  counterSavedMainIp = cfg.mainHost || null;
  counterConnectedHost = null;
  installRendererRecovery(mainWindow, "Counter", async () => {
    connectedHost = null;
    counterConnectedHost = null;
    everConnected = false;
    mainLostSince = 0;
    mainOffPopupShown = false;
    await loadUrlTimeout(mainWindow, mainServerLoadingHtml(), 5_000).catch(() => {});
    if (counterRetryNow) await counterRetryNow();
  });
  showWhenReady(mainWindow, true);
  // Tabs (owner Dec 31): pehla tab Counter khud hai; naye tabs
  // usi main computer par khulte hain jis se ye counter is waqt
  // connected hai (host "+" dabane par liya jata hai).
  attachTabBar(mainWindow, { role: "counter",
    homeUrl: () => counterConnectedHost
      ? `http://${counterConnectedHost}:${APP_PORT}/`
      : mainServerLoadingHtml() });
  let connectedHost = null;
  let everConnected = false;
  let wasReachable = false;
  let pendingLanUpdate = false;
  let checking = false;
  let checkGeneration = 0;
  let lastSweepAt = 0;
  let disconnectedByOwner = false;
  let mainLostSince = 0;
  let mainOffPopupShown = false;
  let lastWaitLog = 0;
  let lastConnectedCheckAt = 0;
  const waitLog = (msg) => {
    if (Date.now() - lastWaitLog < 60_000) return;
    lastWaitLog = Date.now();
    log(msg);
  };
  const showDisconnected = async (counterName) => {
    // Owner ka explicit disconnect signal-drop se alag hai: bill
    // screen bhi band, POS use nahi hoga. Draft storage mein safe
    // hai; dobara Connect par POS khud khulega.
    if (!disconnectedByOwner || !mainWindow.webContents.getURL().startsWith("data:")) {
      disconnectedByOwner = true;
      everConnected = false;
      mainLostSince = 0;
      mainOffPopupShown = false;
      connectedHost = null;
      counterConnectedHost = null;
      log("This counter was disconnected from the main computer; showing Main server disconnected.");
      await loadUrlTimeout(mainWindow, mainServerDisconnectedHtml(counterName || cfg.counterName || ""), 5_000).catch(() => {});
    }
  };
  const showOff = async () => {
    // Main band, POS khula tha (owner Dec 23, 2026): chand second
    // ke blip par bill screen waisi ki waisi (draft screen par,
    // queued sale idempotent clientRef se sync hogi); grace guzar
    // jaye to "Main computer disconnected" popup — POS band,
    // draft is counter ke storage mein safe, main wapas aate hi
    // POS khud khulega (connectedHost null hai, ready block
    // dobara load karega). Owner disconnect par ye popup nahi,
    // uski apni screen hai.
    if (everConnected) {
      if (disconnectedByOwner) return;
      if (!mainLostSince) mainLostSince = Date.now();
      if (shouldShowMainOffPopup({
        everConnected, disconnectedByOwner,
        popupShown: mainOffPopupShown, lostSince: mainLostSince, now: Date.now(),
      })) {
        mainOffPopupShown = true;
        connectedHost = null;
        counterConnectedHost = null;
        log("Main computer disconnected; showing the disconnected popup on this counter. The bill draft is safe on this counter.");
        await loadUrlTimeout(mainWindow, mainComputerDisconnectedHtml(), 5_000).catch(() => {});
        return;
      }
      if (!mainOffPopupShown) {
        waitLog("Counter connection lost; keeping the bill screen, auto-reconnecting.");
      }
      return;
    }
    if (connectedHost !== null || !mainWindow.webContents.getURL().startsWith("data:")) {
      connectedHost = null;
      counterConnectedHost = null;
      await loadUrlTimeout(mainWindow, mainServerOffHtml(cfg.mainHost || ""), 5_000).catch(() => {});
    }
  };
  // Account state for Connected Systems (owner Dec 19): ask this
  // counter window who is signed in, at most every 20 seconds so
  // punching is never slowed. Only on a real POS page (http) —
  // the waiting/disconnected screens report unknown, and a 401
  // reports signed out, which is exactly the stuck-screen state
  // the owner needs to see on the main computer.
  const refreshCounterAccount = async () => {
    if (Date.now() - counterAccountProbedAt < 20_000) return;
    counterAccountProbedAt = Date.now();
    try {
      const url = mainWindow.webContents.getURL();
      if (!/^https?:\/\//.test(url)) { counterAccountState = null; return; }
      const account = await Promise.race([
        mainWindow.webContents.executeJavaScript(
          "fetch('/api/me').then(async r=>{if(!r.ok)return{signedIn:false,name:null,username:null};" +
          "const j=await r.json().catch(()=>null);" +
          "const u=j&&j.user?j.user:{};" +
          "const name=u.full_name||(u.email?String(u.email).split('@')[0]:null);" +
          "return{signedIn:true,name:name||null,username:u.email||null}}).catch(()=>null)",
          true,
        ),
        new Promise((resolve) => setTimeout(() => resolve(null), 2_000)),
      ]).catch(() => null);
      counterAccountState =
        account && typeof account.signedIn === "boolean" ? account : null;
    } catch {
      counterAccountState = null;
    }
  };
  const checkOnce = async (generation) => {
    try {
      if (loopStale()) return;
      await refreshCounterAccount();
      // Auto-detect every time: the main computer may get a new IP
      // from the router, and the counter must follow it by itself.
      // Unicast sweep flood throttle (audit Dec 18): waiting mein
      // har cycle ~2500 packet ja rahe the. Broadcast + saved
      // main host har cycle, poora sweep zyada se zyada 30s mein
      // ek dafa.
      const sweep = connectedHost === null && sweepDue(lastSweepAt, Date.now());
      if (sweep) lastSweepAt = Date.now();
      let found = await discoverMain(cfg, cfg.mainHost ? 2500 : 6000, sweep);
      if (loopStale()) return;
      // Connected counter, discovery lost (owner Dec 25, 2026:
      // Counter 2 par bill ban gaya, phir screen "Main computer
      // disconnected" par chali gayi jab ke main ON tha): UDP
      // discovery replies drop on shop Wi-Fi while the POS page —
      // plain HTTP from the same main — keeps working. A counter
      // that IS connected probes its main directly over HTTP
      // before the disconnected flow may run; only a failed probe
      // counts as main lost. (Boot par koi fallback nahi — neeche
      // wali Dec 15 rule waisi ki waisi hai.)
      if (shouldProbeLastKnownMain({ found, connectedHost, everConnected })
        && (await probeMain(connectedHost, APP_PORT))) {
        if (loopStale()) return;
        found = lastFoundMain && lastFoundMain.host === connectedHost
          ? lastFoundMain
          : {
              host: connectedHost, port: APP_PORT, ownerReady: true,
              counterName: cfg.counterName || null, version: VERSION,
              updatePort: LAN_UPDATE_PORT,
            };
        waitLog(`Counter: discovery did not answer, but the main computer at ${connectedHost} answered directly — staying connected.`);
      }
      // No saved-address fallback (Dec 15 retest): a counter may
      // connect only when the main computer answers discovery NOW
      // and says the owner account is logged in. The saved host
      // alone proves neither — the main app may be closed with
      // the POS server still running, or the owner logged out.
      const host = found ? found.host : null;
      const port = found ? found.port : APP_PORT;
      if (found) lastFoundMain = found;
      if (found && found.disconnected) {
        wasReachable = false;
        if (generation === checkGeneration && !loopStale()) await showDisconnected(found.counterName);
        return;
      }
      if (disconnectedByOwner && found && !found.disconnected) {
        disconnectedByOwner = false;
        log("Counter connected again from the main computer; reopening the POS.");
      }
      const reachable = !!host && found.ownerReady === true && (await probeMain(host, port));
      // LAN auto-update (owner Dec 16: main update counter auto
      // nahi): trigger moments are boot / not-yet-connected,
      // waiting screen aur login screen. RECONNECT akela trigger
      // NAHI hai (audit Dec 18): signal wapas aate hi bill screen
      // khuli ho sakti hai, mid-bill update install draft/bill
      // ko khatre mein dalta tha. Reconnect par pending yaad
      // rakho; agle safe moment (login screen) par update khud
      // shuru hoga. Package ready na ho to lanUpdateFromMain
      // false deta hai aur har agla safe check dobara koshish
      // karta hai.
      const reconnected = reachable && !wasReachable && everConnected;
      if (reconnected && found && compareVersions(found.version, VERSION) > 0) {
        pendingLanUpdate = true;
      }
      if (found && compareVersions(found.version, VERSION) > 0) {
        const url = mainWindow.webContents.getURL();
        const safeMoment = isLanUpdateSafeMoment({ connectedHost, everConnected, url });
        if (generation !== checkGeneration || loopStale()) return;
        if (safeMoment && (await lanUpdateFromMain(found))) return;
        if (loopStale()) return;
      } else if (found) {
        pendingLanUpdate = false;
      }
      wasReachable = reachable;
      if (reachable) {
        mainLostSince = 0;
        if (mainOffPopupShown) {
          mainOffPopupShown = false;
          log("Main computer is back; reopening the POS on this counter.");
        }
      }
      if (!found) {
        waitLog("Counter waiting: no main computer answered on this network yet.");
      } else if (found.ownerReady !== true) {
        waitLog(`Counter waiting: main computer ${host} found, owner account not logged in there yet.`);
      }
      if (found && found.ownerReady === true && !reachable) {
        waitLog(`Counter waiting: main computer ${host}:${port} answered discovery but the POS page did not open (firewall?).`);
      }
      if (generation !== checkGeneration || loopStale()) return;
      const ready = reachable;
      if (ready) {
        everConnected = true;
        counterConnectedHost = host;
        if (connectedHost !== host) {
          connectedHost = host;
          if (cfg.mainHost !== host || (found.counterName && cfg.counterName !== found.counterName)) {
            cfg.mainHost = host;
            counterSavedMainIp = host;
            if (found.counterName) cfg.counterName = found.counterName;
            saveRoleConfig(cfg);
            if (found.counterName) {
              mainWindow.setTitle(`Cash & Carry Offline POS — ${found.counterName} v${VERSION}`);
              log(`This counter is ${found.counterName} on the main computer.`);
            }
          }
          log(`Counter connected to main computer at ${host}:${port}.`);
          await loadUrlTimeout(mainWindow, `http://${host}:${port}/`);
        }
      } else {
        await showOff();
      }
    } catch (e) {
      log(`Counter main check: ${e.message}`);
      if (generation === checkGeneration && !loopStale()) await showOff();
    }
  };
  const check = async (force = false) => {
    if (loopStale()) return;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (checking && !force) return;
    // Connected + stable: discovery broadcast + HTTP probe every
    // 3s forever kept counter/main busy (mouse busy circle Dec 23).
    // Waiting/reconnect still checks every 3s; a healthy connected
    // counter re-verifies every 15s (disconnect still caught fast,
    // Retry/force always runs at once).
    if (!force && connectedHost && wasReachable && Date.now() - lastConnectedCheckAt < 15_000) return;
    lastConnectedCheckAt = Date.now();
    if (force && checking) {
      // Retry ruka hua tha (owner Dec 16: main ON, counter Retry
      // par atka, khud chale): purani hung check ko stale kar ke
      // foran nayi reconnect/update check chalao.
      log("Counter retry forced: clearing a stuck connection check and reconnecting now.");
    }
    checking = true;
    const generation = ++checkGeneration;
    try {
      await Promise.race([
        checkOnce(generation),
        new Promise((_, reject) => setTimeout(
          () => reject(new Error("Counter connection check timed out; reconnecting automatically.")),
          25_000,
        )),
      ]);
    } catch (e) {
      log(`Counter reconnect watchdog: ${e.message}`);
      if (generation === checkGeneration && !loopStale()) {
        connectedHost = null;
        counterConnectedHost = null;
        await showOff();
      }
    } finally {
      if (generation === checkGeneration) checking = false;
    }
  };
  counterRetryNow = () => check(true);
  counterSetManualMain = async (ip) => {
    log(`Manual main IP set from counter screen: ${ip}; testing exact address.`);
    const found = await discoverMain({ ...cfg, mainHost: ip }, 4000, false, ip);
    if (!found) {
      return { ok: false, status: `Main computer was not found at this IP (${ip}). Check that the main computer is ON and on the same Wi-Fi or wired network.` };
    }
    if (found.disconnected) {
      return { ok: false, status: "This counter has been disconnected from the main server. Please ask the owner to connect it again from the main computer (Counter History > Connected Systems > Connect)." };
    }
    if (found.ownerReady !== true) {
      return { ok: false, status: `Main computer found (${found.host}), but the owner account is not logged in. Log in as owner on the main computer and this counter will connect automatically.` };
    }
    const reachable = await probeMain(found.host, found.port);
    if (!reachable) {
      return { ok: false, status: `Main computer found (${found.host}), but the POS page did not open. Allow the POS in the firewall on the main computer.` };
    }
    cfg.mainHost = ip;
    counterSavedMainIp = ip;
    saveRoleConfig(cfg);
    await check(true);
    return counterConnectedHost === ip
      ? { ok: true, status: `Connected to main computer (${ip}).` }
      : { ok: false, status: `Main computer found (${ip}), but connection did not complete. Automatic checking is still ON.` };
  };
  await loadUrlTimeout(mainWindow, mainServerLoadingHtml(), 5_000).catch(() => {});
  if (loopStale()) return;
  // No feed check on a counter: update sirf main computer se,
  // main ke update ke baad (owner Dec 21, 2026).
  // Independent tick: ek check hang ho jaye to loop bhi nahi
  // rukta; watchdog stale check saaf kar ke khud reconnect/update
  // karta hai, Retry dabane ki zaroorat nahi. Timer module-level
  // hai taake role reset / re-boot isay cancel kar sake.
  void check();
  counterLoopTimer = setInterval(() => { void check(); }, 3_000);
  if (counterLoopTimer.unref) counterLoopTimer.unref();
}

// Main computer only: counters cannot reach this computer until
// Windows Firewall allows the shop-network ports (see firewall.cjs).
// Check quietly; ask once (one UAC Yes) only when a rule is
// missing. Never blocks the POS from opening.
function firewallRuleMissing(rule) {
  return new Promise((resolveCheck) => {
    const child = spawn("netsh", firewall.showRuleArgs(rule), { windowsHide: true, stdio: "ignore" });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } resolveCheck(true); }, 10_000);
    child.on("error", () => { clearTimeout(timer); resolveCheck(true); });
    child.on("exit", (code) => { clearTimeout(timer); resolveCheck(code !== 0); });
  });
}
async function missingFirewallRules() {
  const checks = await Promise.all(firewall.RULES.map(async (rule) => ({ rule, missing: await firewallRuleMissing(rule) })));
  return checks.filter((x) => x.missing).map((x) => x.rule);
}
async function ensureLinuxFirewall() {
  // Ubuntu ufw default band hota hai; agar ON hai aur shop ports
  // band hain to ek dafa admin password se allow karo (roz nahi).
  try {
    const status = spawnSync("ufw", ["status"], { encoding: "utf8", timeout: 10_000 });
    if (status.error || !/Status:\s*active/i.test(status.stdout || "")) {
      log("Linux firewall (ufw) is not blocking counters.");
      return;
    }
    const ports = ["3100/tcp", "3101/udp", "3102/tcp", "8080/tcp"];
    const missing = ports.filter((p) => !(status.stdout || "").includes(p.split("/")[0]));
    if (missing.length === 0) {
      log("Linux firewall already allows counters on the shop network.");
      return;
    }
    const marker = join(DATA_DIR, "firewall-asked.json");
    try {
      const asked = JSON.parse(readFileSync(marker, "utf8"));
      if (Date.now() - Number(asked.at || 0) < 24 * 60 * 60 * 1000) return;
    } catch { /* first ask */ }
    writeFileSync(marker, JSON.stringify({ at: Date.now() }));
    log(`Linux firewall rules missing for counters (${missing.join(", ")}); asking for admin permission.`);
    const rules = missing.map((p) => `ufw allow from 192.168.0.0/16 to any port ${p.split("/")[0]} proto ${p.split("/")[1]}; ufw allow from 10.0.0.0/8 to any port ${p.split("/")[0]} proto ${p.split("/")[1]}; ufw allow from 172.16.0.0/12 to any port ${p.split("/")[0]} proto ${p.split("/")[1]}`).join("; ");
    const child = spawn("pkexec", ["/bin/sh", "-c", rules], { stdio: "ignore" });
    child.on("error", (e) => log(`Linux firewall: ${e.message}`));
    child.on("exit", (code) => log(code === 0
      ? "Linux firewall now allows counters on the shop network."
      : "Linux firewall still blocks counters; will ask again tomorrow."));
  } catch (e) {
    log(`Linux firewall check: ${e.message}`);
  }
}
async function ensureMainFirewall() {
  if (!app.isPackaged) return;
  if (IS_LINUX) return ensureLinuxFirewall();
  if (process.platform !== "win32") return;
  try {
    const missing = await missingFirewallRules();
    if (missing.length === 0) {
      log("Windows Firewall already allows counters on the shop network.");
      return;
    }
    // Do not nag on every start if the owner pressed No: ask at
    // most once a day until the rules exist.
    const marker = join(DATA_DIR, "firewall-asked.json");
    try {
      const asked = JSON.parse(readFileSync(marker, "utf8"));
      if (Date.now() - Number(asked.at || 0) < 24 * 60 * 60 * 1000) return;
    } catch { /* first ask */ }
    writeFileSync(marker, JSON.stringify({ at: Date.now() }));
    log(`Windows Firewall rules missing for counters (${missing.map((r) => r.port).join(", ")}); asking Windows to allow the shop network.`);
    const inner = firewall.elevatedAddCommand(missing).replace(/'/g, "''");
    const ps = spawn("powershell.exe", [
      "-NoProfile", "-WindowStyle", "Hidden", "-Command",
      `Start-Process cmd -ArgumentList '/c ${inner}' -Verb RunAs -Wait`,
    ], { windowsHide: true, stdio: "ignore" });
    ps.on("exit", async () => {
      const still = await missingFirewallRules();
      log(still.length === 0
        ? "Windows Firewall now allows counters on the shop network."
        : "Windows Firewall still blocks counters; owner pressed No or Windows refused. Will ask again tomorrow.");
    });
  } catch (e) {
    log(`Firewall check: ${e.message}`);
  }
}

// Ek waqt mein ek hi boot (owner Dec 18: shortcut click par app
// nahi khulti / Starting database par atak jati thi). Splash
// window pehle mainWindow mein nahi thi, is liye startup ke
// doran doosra icon click showMainWindow fail karke doosra boot
// chala deta tha — do splash, launcher/port ki larai, heal loop.
// Ab doosra click sirf maujooda window samne lata hai.
let bootInFlight = false;
// Cursor scheme apply ab boot ke BAAD hota hai (jad wala
// fix, Dec 24): pehle ye process start hotay hi chalti thi —
// reg spawns + PowerShell cold start (slow PC par seconds
// ki CPU) bilkul usi doran jab window, database aur POS app
// bhi start ho rahe thay. Woh bojh cold start ko bhaari
// karta tha aur renderer ko CPU se mehroom karke Windows
// ke busy circle ki wajah banta tha. Ab pehle window khulta
// hai aur POS ready hota hai; scheme apply 5s baad peeche
// hota hai (watchdog phir bhi hamesha rehta hai). Boot ke
// doran wali hifazat in-app suppression CSS + cursor guard
// pehle se maujood hai.
let cursorSchemeDeferredStarted = false;
function scheduleCursorSchemeAfterBoot() {
  if (cursorSchemeDeferredStarted) return;
  cursorSchemeDeferredStarted = true;
  const t = setTimeout(() => { void initBusyCursorScheme(); }, 5_000);
  if (t.unref) t.unref();
}
async function boot() {
  if (bootInFlight) {
    log("POS is already opening; bringing its window to the front.");
    showMainWindow();
    return;
  }
  bootInFlight = true;
  try {
    await bootInner();
  } finally {
    bootInFlight = false;
  }
  scheduleCursorSchemeAfterBoot();
}

async function bootInner() {
  mkdirSync(DATA_DIR, { recursive: true });
  rotateLog();
  settleUpdateMarkerOnBoot();
  // Windows sign-in par app khud khulay. Ye sirf startup entry
  // self-heal karta hai; saved Main/Counter role bilkul nahi
  // chhedta, is liye har computer apne role mein hi khulta hai.
  // Har boot par check lazmi hai (owner Dec 18): pehle version
  // marker gate tha — ek dafa verify ho jaye to phir kabhi check
  // nahi, aur Run entry OFF/delete/purani path par reh jaye to
  // system on par app khulti hi nahi thi. ensureAutoLaunch entry
  // sahi ho to write nahi karta, is liye boot slow nahi hota.
  // Window pehle, ye self-heal baad mein background mein
  // (owner Dec 18: click par window foran aaye): registry +
  // shortcut writes synchronous hain aur slow PC par splash
  // ko rok dete thay. Timer splash/setup window banne aur
  // launcher start honay ke baad chalta hai, har boot par.
  setTimeout(() => {
    ensureAutoLaunch(app, { log, execPath: APPIMAGE_PATH || process.execPath });
    // Update ke baad blank shortcut icon khud theek ho (owner
    // Dec 18): desktop + Start Menu shortcut har boot sahi
    // target/icon se likha jata hai.
    ensureWindowsShortcuts({
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      desktopDir: app.getPath("desktop"),
      appDataDir: app.getPath("appData"),
      shell,
      log,
    });
  }, 1_500).unref?.();
  const roleCfg = readRoleConfig();
  // Purani install (identity file se pehle ki) ka deviceId har
  // boot par identity file mein backfill karo, taake uninstall
  // ke baad bhi wahi pehchan rahe (audit Dec 18).
  if (roleCfg?.deviceId) writeDeviceIdentity(roleCfg.deviceId);
  if (!roleCfg) {
    // Fresh install (or role reset): pehli screen hamesha
    // Main/Counter choice (owner Dec 16 — uninstall/reinstall par
    // purani setting nahi rehni chahye). Shop data is computer par
    // ho to bhi safe rehta hai; Main choose karte hi wahi khulta hai.
    return bootSetup();
  }
  currentRole = roleCfg.role;
  startCounterPrinter();
  if (roleCfg.role === "counter") return bootCounter(roleCfg);
  stopCounterLoop();
  startCounterGate();
  startDiscoveryResponder();
  startLanUpdateServer();
  const splash = splashWindow();
  // Splash hi mainWindow hai shuru se: startup ke doran shortcut
  // click isi window ko samne layega, doosra boot nahi chalega.
  mainWindow = splash;
  log(`Startup benchmark: window shown in ${Date.now() - BOOT_STARTED_AT}ms.`);
  // Firewall netsh checks synchronous hain; splash/launcher ko
  // rok kar fast open slow na karein. POS start ke saath peeche
  // check ho jayega, counters ke liye rule phir bhi ensure hoga.
  setTimeout(() => { void ensureMainFirewall(); }, 30_000).unref?.();
  // A previous POS may still be serving (crash/restart overlap):
  // reuse it instead of starting a second copy that dies on the
  // busy port and takes the database down with it.
  const setSplashStatus = (text) => {
    if (!splash.isDestroyed()) {
      splash.webContents.executeJavaScript(
        `document.getElementById('status').textContent = ${JSON.stringify(text)}`,
      ).catch(() => {});
    }
  };
  bootingMain = true;
  let opened = false;
  let lastError = null;
  for (let attempt = 0; attempt < STARTUP_ATTEMPTS.length; attempt++) {
    const plan = STARTUP_ATTEMPTS[attempt];
    try {
      let alreadyRunning = attempt === 0 && await probeMain("127.0.0.1", INTERNAL_APP_PORT);
      if (alreadyRunning) {
        const runningVersion = await new Promise((resolveVersion) => {
          const req = http.get({ host: "127.0.0.1", port: INTERNAL_APP_PORT, path: "/api/health", timeout: 3000 }, (res) => {
            let raw = "";
            res.on("data", (d) => { raw += d; });
            res.on("end", () => { try { resolveVersion(JSON.parse(raw)?.version || null); } catch { resolveVersion(null); } });
          });
          req.on("error", () => resolveVersion(null));
          req.on("timeout", () => { req.destroy(); resolveVersion(null); });
        });
        if (runningVersion !== VERSION) {
          // Null version counts too (Dec 18, 2026): a pre-1.1.68 /
          // manual process with no OFFLINE_VERSION was reused
          // forever, serving the old Counter History 500 code
          // while the new desktop churned on Starting database.
          log(`Old POS v${runningVersion || "unknown"} still running after update to v${VERSION}; healing before opening.`);
          alreadyRunning = false;
          await healStartupProcesses({ attempt, label: plan.label, message: "old POS version still running", lastStatus: 200 });
        }
      }
      if (!alreadyRunning && attempt === 0 &&
          await probeMain("127.0.0.1", APP_PORT)) {
        // Something answers on the LAN port while the internal
        // app is down: a previous version serving counters
        // directly, with no disconnect gate. Heal it away so the
        // gate can take the port; shop data is never touched.
        log("Previous POS still serving the counter port directly; healing so the counter gate can open.");
        await healStartupProcesses({ attempt, label: plan.label, message: "previous POS on counter port", lastStatus: 200 });
      }
      if (alreadyRunning) log("POS already running on this computer; opening it.");
      else {
        // A healthy database from the previous run stays running;
        // only the stale launcher/app are replaced. Killing the
        // whole tree forced WAL recovery every cold open.
        const dbPortOpen = await portOpen(activePgPort());
        await killStaleLauncher({ preserveDatabase: dbPortOpen });
        startLauncher();
      }
      log(`Startup benchmark: launcher phase at ${Date.now() - BOOT_STARTED_AT}ms (alreadyRunning=${alreadyRunning}).`);
      await waitForApp(plan.waitMs, (seconds) => {
        if (seconds > 0 && seconds % 2 === 0) {
          // Launcher ka asal phase splash par: 70s andhere mein
          // atka nahi lagega, progress saaf dikhega.
          let phase = "Starting database, printer and counter";
          try {
            const st = JSON.parse(readFileSync(join(DATA_DIR, "startup-status.json"), "utf8"));
            const msg = String(st.msg || "");
            if (/database|Database/.test(msg)) phase = "Starting database";
            else if (/shop|Shop/.test(msg)) phase = "Checking shop account and settings";
            else if (/POS app/.test(msg)) phase = "Opening the POS";
            else if (/printer|Printer/.test(msg)) phase = "Starting printer";
          } catch { /* status abhi nahi */ }
          setSplashStatus(seconds >= 30
            ? `${phase}… ${seconds}s. Shop data is safe; this computer is still starting.`
            : `${phase}… ${seconds}s`);
        }
        if (seconds > 0 && seconds % 10 === 0) {
          log(`Startup waiting: attempt ${attempt + 1}, ${seconds}s, launcher=${launcher ? "running" : "exited"}.`);
        }
      });
      opened = true;
      break;
    } catch (e) {
      lastError = e;
      log(`Startup attempt ${attempt + 1} failed: ${e.message}`);
      if (!shouldHeal(attempt)) break;
      setSplashStatus("POS did not open in time. Healing and reopening automatically…");
      await healStartupProcesses({
        attempt, label: plan.label, message: e.message, lastStatus: e.lastStatus,
      });
    }
  }
  bootingMain = false;
  if (!opened) {
    scheduleAutoHeal(lastError?.message || "startup attempts exhausted");
    return;
  }
  // Yehi instant window POS hai — doosri window banane ka delay nahi.
  mainWindow = splash;
  log(`Startup benchmark: POS ready in ${Date.now() - BOOT_STARTED_AT}ms from app launch.`);
  installRendererRecovery(mainWindow, "Main", async () => {
    await loadUrlTimeout(mainWindow, `http://127.0.0.1:${APP_PORT}/`, 12_000).catch(() => {});
  });
  showWhenReady(mainWindow, true);
  // Tabs (owner Dec 31): pehla tab Server khud hai; naye tabs
  // isi local POS par khulte hain, har ek apni sign-in session
  // ke saath.
  attachTabBar(mainWindow, { role: "main",
    homeUrl: () => `http://127.0.0.1:${APP_PORT}/` });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  installMenu();
  // Counters may connect only while the main computer itself
  // holds an authorised sign-in (Dec 15 retest: any non-login
  // page used to open the gate, so Counter 1 logged in on the
  // main PC let counters in — a counter account still never
  // counts). The authorised sign-ins are the OWNER account and,
  // since the Server ID landed (owner Dec 31, 2026), the SERVER
  // account: it exists precisely so the server can be ON with
  // counters connected while the owner's own ID is logged out,
  // and it can only sign in on this very computer. The decision
  // itself is pure (main-ready.cjs): the 1.1.200 shell asked
  // only role === "owner", so a Server sign-in answered role
  // "server", readiness stayed false, and every counter sat on
  // "Waiting for the main system" while the server ran.
  // Every tab has its own session, so every tab is asked; an
  // authorised sign-in in ANY tab of this window opens the gate.
  const fetchMeWithSession = async (sess) => {
    try {
      const cookies = await sess.cookies.get({
        url: `http://127.0.0.1:${APP_PORT}/`,
      });
      const header = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
      return await new Promise((resolve) => {
        const req = http.get(
          {
            host: "127.0.0.1", port: APP_PORT, path: "/api/me",
            timeout: 3000, headers: header ? { cookie: header } : {},
          },
          (res) => {
            let raw = "";
            res.on("data", (d) => { raw += d; });
            res.on("end", () => {
              try {
                const j = JSON.parse(raw);
                resolve(j ? {
                  role: j.role || null,
                  isServerAccount: j.isServerAccount === true || (j.user && j.user.is_server_account) === true,
                  name: (j.user && j.user.full_name) || null,
                  username: (j.user && j.user.email) || null,
                } : null);
              } catch { resolve(null); }
            });
          },
        );
        req.on("error", () => resolve(null));
        req.on("timeout", () => { req.destroy(); resolve(null); });
      });
    } catch {
      return null;
    }
  };
  const refreshOwnerReady = async () => {
    try {
      // Page ke andar se /api/me (owner Dec 16: main 192.168.1.8
      // found, owner login hai phir bhi "owner not logged in" —
      // bahar se cookie nikalna fail ho raha tha). Same-origin
      // fetch cookie khud bhejta hai, gate hamesha sahi. Ye
      // window ka apna page pehla (Server) tab hai.
      const pageMe = await mainWindow.webContents.executeJavaScript(
        "fetch('/api/me').then(r=>r.json()).then(j=>j?{role:j.role||null,isServerAccount:(j.isServerAccount===true||!!(j.user&&j.user.is_server_account)),name:(j.user&&j.user.full_name)||null,username:(j.user&&j.user.email)||null}:null).catch(()=>null)",
        true,
      ).catch(() => null);
      const mes = [pageMe];
      // Baqi tabs (har ek apni session partition): cookie rasta.
      const seenSessions = new Set([mainWindow.webContents.session]);
      const extraSessions = [];
      try {
        for (const view of tabHost?.views?.values() ?? []) {
          const sess = view?.webContents?.session;
          if (sess && !seenSessions.has(sess)) {
            seenSessions.add(sess);
            extraSessions.push(sess);
          }
        }
      } catch { /* tab host not ready yet */ }
      for (const sess of extraSessions) {
        mes.push(await fetchMeWithSession(sess));
      }
      // Page fetch fail ho to is window ki apni session ka
      // cookie rasta bhi try karo (purana fallback, ab server
      // flag ke sath).
      if (!pageMe) mes.push(await fetchMeWithSession(mainWindow.webContents.session));
      const hit = pickMainReady(mes);
      ownerReady = hit.ready;
      mainAccountState = hit.account;
    } catch {
      ownerReady = false;
      mainAccountState = null;
    }
  };
  const trackOwnerLogin = (_event, url) => {
    try {
      new URL(url);
      // /login par bhi foran band karne ki bajaye asal halat
      // dobara gin lo: doosre tab mein authorised sign-in ho to
      // gate khula rahe, na ho to yehi recompute band kar deta
      // hai — Dec 15 wala logout-par-band usool qaim, lekin ek
      // tab ke logout se doosre tab ka gate nahi girta.
      void refreshOwnerReady();
    } catch { /* data: pages */ }
  };
  // Logout / session expiry may not navigate: re-check regularly.
  setInterval(() => { void refreshOwnerReady(); }, 30_000); // was 5s: /api/me + cookie read forever (mouse busy circle Dec 23); navigation still refreshes at once
  mainWindow.webContents.on("did-navigate", trackOwnerLogin);
  mainWindow.webContents.on("did-navigate-in-page", trackOwnerLogin);
  // Slow first page: do not reload it. Reloading restarted the
  // heavy dashboard/login render and made a slow cold open look
  // like another database load. The original navigation keeps
  // loading; renderer recovery handles a truly blank page.
  try {
    await loadUrlTimeout(mainWindow, `http://127.0.0.1:${APP_PORT}/`, 30_000);
  } catch (e) {
    log(`POS page is still opening (${e.message}); keeping the same page loading, database stays up.`);
  }
  setTimeout(() => checkForUpdates(false), 420_000).unref?.();
  scheduleFeedUpdateRecheck();
  // Retired-address cleanup call — now a no-op (owner Dec 24,
  // 2026 reversal: no address is retired).
  retireLegacySyncServer();
  setTimeout(() => syncNow(false, "auto"), 300_000).unref?.();
  scheduleSync();
  installTray();
  autoHealCycle = 0;
  log(`POS counter open. Startup benchmark total: ${Date.now() - BOOT_STARTED_AT}ms.`);
}

// Rendering mode (mouse busy circle Dec 23, offline only): the
// shell used to disable GPU rendering unconditionally, so every
// screen painted through the CPU on the shop PCs — the small
// always-on repaints (till clock, spinners, dashboard refresh)
// kept the renderer behind and Windows showed the busy circle
// beside the mouse for good, while the same screens were clean
// on live web (Chrome, GPU on). GPU is now the default; software
// rendering is kept only for PCs that asked for it (persisted
// blank-page fallback in gpu-mode.cjs, or the support override
// CC_FORCE_SOFTWARE_GPU=1).
{
  let gpuFlag = null;
  try { gpuFlag = JSON.parse(readFileSync(join(DATA_DIR, GPU_FLAG_FILE), "utf8")); } catch { /* first boot */ }
  gpuModeState = decideGpuMode({
    flag: gpuFlag,
    envForce: process.env.CC_FORCE_SOFTWARE_GPU === "1",
    currentVersion: VERSION,
  });
  // Har boot par log (mouse busy circle Dec 23): kis mode mein
  // khula aur flag kis version ka tha, support ko log se hi pata
  // chal jaye — pehle ye kahin likha hi nahi aata tha. A flag from
  // an older version does not apply (gpu-mode.cjs): the PC gets
  // one fresh GPU trial on this version.
  log(`Rendering mode: ${gpuModeState} (version ${VERSION}, saved flag: ${gpuFlag ? `software=${gpuFlag.software === true}, flag version=${gpuFlag.version || "none"}` : "none"}).`);
  // One-shot flag (permanent hal, Dec 23): the flag was written
  // for THIS boot only — apply ho ya stale ho, is boot ke baad
  // file khatam. Software rendering ab kabhi ek boot se aage
  // carry nahi hoti: ghalat flag wala PC agle start par khud
  // GPU par wapas, bina kisi update ke. Asal blank-GPU PC GPU
  // boot par dobara detect karke usi session mein fallback
  // relaunch se software mode mein khul jata hai — koi PC
  // kisi mode mein phansta nahi.
  const flagPlan = bootFlagPlan(gpuFlag, VERSION);
  if (flagPlan.consume) {
    try { rmSync(join(DATA_DIR, GPU_FLAG_FILE), { force: true }); } catch { /* best effort */ }
    log(`GPU software flag ${flagPlan.applySoftware ? "applied for this boot and" : "did not apply and was"} cleared; software rendering never carries past one boot.`);
  }
}
if (gpuModeState === "software") app.disableHardwareAcceleration();
// GPU sach log (mouse circle v1.1.152 par bhi): the "Rendering
// mode" line only records the shell's DECISION — Chromium can
// still quietly paint through SwiftShader (software GL) on a
// blacklisted/old driver while the line says "gpu", and a GPU
// process that keeps crashing makes the window flicker busy.
// Once the app is ready, log the ACTUAL feature status + device
// so offline-pos.log settles it without guessing, and log every
// GPU process exit after that.
// Windows busy-cursor — PERMANENT apply, app ke andar se
// (owner Dec 24, 2026, naya hukm): owner ne khud Settings se
// busy cursor band kiya tha, laptop restart par woh manual
// setting reset ho gayi. Hukm: hal app ke andar se permanent
// ho jo restart ke baad bhi barkarar rahe. Deep research ki
// wajah cursor-scheme.cjs ke header mein hai: restart wala
// circle cold-start ka OS cursor hai jahan in-app guard
// (mouseMove reassert) pohanch hi nahi sakta, aur ek-dafa ki
// setting logon par theme/scheme reapply se reset ho jati
// hai. Pakka hal: app HAR start par — lekin boot mukammal
// honay ke BAAD, peeche (jad wala fix: is ka PowerShell/reg
// bojh cold start ki race mein nahi parta) — busy slots
// (AppStarting/Wait) plain arrow par set karti
// hai + SPI_SETCURSORS session reload + registry se verify,
// aur phir watchdog (60s) reset pakre to dobara apply kar
// deta hai — restart ho ya mid-session reset, circle wapas
// aa hi nahi sakta. Kisi ke system par haath se setting
// karne ki zaroorat nahi: app har system par khud karti hai.
// Asal jad ka hal is ke sath wala cold-start halka karna
// hai (process-run.cjs): main process boot par freeze hi
// na ho to Windows ko busy circle dikhane ki wajah hi
// nahi banti.
// Hifazat: sirf 2 busy slots; asal values pehli apply se
// pehle EK dafa backup hoti hain (kabhi overwrite nahi;
// purani build ka .restored.json backup bhi asal maan kar
// reuse hota hai); opt-out CC_SHOW_BUSY_CURSOR=1 par asal
// values restore + apply/watchdog band.
// Freeze safety: saari reg/PowerShell calls async spawn
// hain; watchdog sirf 2 halki queries/60s karta hai, timer
// unref'd hai — screen freeze ka koi chance nahi.
const CURSOR_SCHEME_BACKUP_FILE = join(DATA_DIR, "cursor-scheme-backup.json");
function runReg(args) {
  return new Promise((resolve) => {
    try {
      const p = spawn("reg", args, { windowsHide: true });
      let out = "";
      if (p.stdout) p.stdout.on("data", (d) => { out += d; });
      p.on("error", () => resolve({ out: null, code: -1 }));
      p.on("close", (code) => resolve({ out, code: code ?? -1 }));
    } catch { resolve({ out: null, code: -1 }); }
  });
}
// Session reload: registry value badalna hi kaafi nahi —
// Windows scheme ko session mein cache rakhta hai. Legacy
// restore ke baad SPI_SETCURSORS reload lazmi hai warna
// chalta session purani (badli hui) scheme hi dikhata rahega.
// Reload PowerShell Add-Type se (cursor-scheme.cjs), async —
// main process block nahi hota.
function runCursorReload() {
  return new Promise((resolve) => {
    try {
      const p = spawn("powershell.exe", cursorReloadArgs(), { windowsHide: true });
      p.on("error", () => resolve(false));
      p.on("close", (code) => resolve(code === 0));
    } catch { resolve(false); }
  });
}
async function readCursorSlotValues() {
  const values = {};
  for (const name of BUSY_SLOTS) {
    const r = await runReg(regQueryArgs(name));
    values[name] = r && r.out ? parseRegValue(r.out, name) : null;
  }
  return values;
}
function readCursorBackupFile(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && Array.isArray(parsed.entries) && parsed.entries.length) return parsed.entries;
  } catch { /* file nahi ya kharab — backup nahi */ }
  return null;
}
// Asal values ka backup: live backup file, warna purani
// build ke restore ke baad bachi hui .restored.json (us mein
// bhi asal values hi hain — wahi reuse hogi, naya backup
// unhi se banega).
function readCursorOriginals() {
  return readCursorBackupFile(CURSOR_SCHEME_BACKUP_FILE)
    || readCursorBackupFile(CURSOR_SCHEME_BACKUP_FILE + ".restored.json");
}
// Backup EK dafa banta hai aur kabhi overwrite nahi hota —
// warna "asal" values ki jagah hamari lagayi hui arrow hi
// save ho jayegi aur opt-out restore bekaar ho jayega.
async function ensureCursorOriginalsBackup() {
  if (readCursorOriginals()) return;
  const values = await readCursorSlotValues();
  const entries = BUSY_SLOTS
    .filter((name) => typeof values[name] === "string" && values[name])
    .map((name) => ({ name, value: values[name] }));
  if (!entries.length) return;
  try {
    writeFileSync(CURSOR_SCHEME_BACKUP_FILE, JSON.stringify({ savedAt: new Date().toISOString(), entries }, null, 2));
  } catch { /* backup best effort — apply phir bhi chalega */ }
}
// Ek apply cycle: dono busy slots plain arrow par, phir
// SPI_SETCURSORS session reload (us ke baghair chalta
// session purani scheme hi dikhata rehta hai — v1.1.155 ka
// sabak), phir registry se wapas parh kar verify. Success
// ki log line sirf verify pass par — pehle wali
// unconditional line jhooti sabit hui thi.
async function applyBusyCursorScheme(reason) {
  for (const name of BUSY_SLOTS) await runReg(regAddArgs({ name, value: ARROW_VALUE }));
  const reloaded = await runCursorReload();
  const values = await readCursorSlotValues();
  const applied = schemeApplied(values);
  if (applied && reloaded) {
    log(`Busy cursor off (verified): AppStarting and Wait point to the plain arrow, session reloaded [${reason}]. Windows can no longer show the loading circle for this app, including after a restart — the app reapplies this itself on every start.`);
  } else {
    log(`Busy cursor apply WARNING: applied=${applied}, sessionReload=${reloaded ? "ok" : "FAILED"} [${reason}] — the watchdog will retry.`);
  }
  return applied && reloaded;
}
// Opt-out (CC_SHOW_BUSY_CURSOR=1, support): asal values
// backup se wapas + session reload, phir backup file
// .restored.json — apply/watchdog bilkul band.
async function restoreOriginalCursorScheme(entries) {
  try {
    for (const e of entries) await runReg(regAddArgs(e));
    const reloaded = await runCursorReload();
    const values = await readCursorSlotValues();
    const restored = entries.every((e) => (values[e.name] || "").trim().toLowerCase() === String(e.value).trim().toLowerCase());
    if (restored && reloaded) {
      try { renameSync(CURSOR_SCHEME_BACKUP_FILE, CURSOR_SCHEME_BACKUP_FILE + ".restored.json"); } catch { /* pehle se renamed */ }
      log("Busy cursor setting restored to the original Windows values (CC_SHOW_BUSY_CURSOR=1 opt-out). The app will not reapply it while the opt-out is set.");
    } else {
      log(`Busy cursor restore WARNING: restored=${restored}, sessionReload=${reloaded ? "ok" : "FAILED"} — will retry on the next start.`);
    }
  } catch { /* best effort: restore kabhi boot nahi rokta */ }
}
let cursorWatchdogTimer = null;
async function initBusyCursorScheme() {
  const originals = readCursorOriginals();
  const plan = cursorSchemePlan({
    platform: process.platform,
    optOut: !busyCursorSuppressed(),
    backupExists: Boolean(originals),
  });
  if (plan.restore) { await restoreOriginalCursorScheme(originals); return; }
  if (!plan.apply) return;
  try {
    await ensureCursorOriginalsBackup();
    await applyBusyCursorScheme("app start");
    if (plan.watchdog && !cursorWatchdogTimer) {
      // Restart-proof ka doosra hissa: theme/driver/Windows
      // mid-session values reset kar de to watchdog pakar
      // kar dobara apply kar deta hai. Sirf 2 halki reg
      // queries har 60s, timer unref'd — freeze mumkin nahi.
      cursorWatchdogTimer = setInterval(() => {
        void (async () => {
          try {
            const values = await readCursorSlotValues();
            if (schemeNeedsApply(values)) {
              log("Busy cursor setting was reset by Windows or a theme change; reapplying it now.");
              await applyBusyCursorScheme("watchdog");
            }
          } catch { /* watchdog best effort */ }
        })();
      }, WATCHDOG_INTERVAL_MS);
      if (cursorWatchdogTimer.unref) cursorWatchdogTimer.unref();
      // Neend se jagna / unlock bhi scheme reapply ka lamha
      // ho sakta hai — wahan bhi ek check.
      try {
        powerMonitor.on("resume", () => { void initBusyCursorSchemeCheck(); });
        powerMonitor.on("unlock-screen", () => { void initBusyCursorSchemeCheck(); });
      } catch { /* powerMonitor unavailable in dev */ }
    }
  } catch { /* best effort: cursor setup kabhi boot nahi rokta */ }
}
async function initBusyCursorSchemeCheck() {
  try {
    const values = await readCursorSlotValues();
    if (schemeNeedsApply(values)) await applyBusyCursorScheme("resume/unlock");
  } catch { /* best effort */ }
}
app.whenReady().then(() => {
  try {
    const s = app.getGPUFeatureStatus();
    log(`GPU status: gpu_compositing=${s.gpu_compositing}, webgl=${s.webgl}, webgl2=${s.webgl2}, video_decode=${s.video_decode}, rasterization=${s.rasterization}.`);
  } catch { /* status is diagnostic only */ }
  try {
    void app.getGPUInfo("basic").then((info) => {
      const g = info && Array.isArray(info.gpuDevice) ? info.gpuDevice[0] : null;
      if (g) log(`GPU device: vendor=${g.vendorString || g.vendorId || "?"}, device=${g.deviceString || g.deviceId || "?"}, driver=${g.driverVersion || "?"}.`);
    }).catch(() => { /* diagnostic only */ });
  } catch { /* diagnostic only */ }
}).catch(() => { /* the real boot below logs its own failures */ });
app.on("child-process-gone", (_event, details) => {
  if (details && details.type === "GPU") {
    log(`GPU process gone (${details.reason || "unknown"}, exit ${details.exitCode ?? "?"}); Chromium restarts it or falls back on its own — shell rendering mode stays ${gpuModeState}.`);
  }
});
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  const reopenFromShortcut = () => {
    // Dobara icon click = warm window foran, naya start nahi.
    // Window tray mein chhupi ho, minimize ho, ya startup chal
    // raha ho — har haal mein wahi window samne aayegi. Boot sirf
    // tab jab window hi nahi (Exit ke baad ka pehla click asal
    // naya process hota hai, ye handler warm process ka hai).
    openPosWindow();
  };
  app.on("second-instance", reopenFromShortcut);
  // Linux dock / macOS icon click bhi wahi reopen hai.
  app.on("activate", reopenFromShortcut);
  // Cursor scheme apply yahan NAHI: woh boot mukammal honay
  // ke baad peeche hota hai (scheduleCursorSchemeAfterBoot)
  // taake us ka PowerShell/reg bojh cold start ki race mein
  // na pare — startup halka rahe, yahi jad wala hal hai.
  app.whenReady().then(() => boot()).catch((e) => {
    log(`Boot failed: ${e.message}`);
    scheduleAutoHeal(e.message);
  });
  app.on("window-all-closed", () => {
    if (transitioning) return;
    // Warm tray mode: window band = server warm, quit sirf Exit se.
    if (!quitting && tray) return;
    stopAll();
    app.quit();
  });
  let sessionReleaseDone = false;
  app.on("before-quit", (event) => {
    // Session release pehle (owner Dec 31, 2026): app band
    // honay par har tab ki sign-in wapas kar do taake koi
    // account band app ke peeche "connected" ya login-blocked
    // na reh jaye. Release ke liye app server zinda chahiye,
    // is liye stopAll is ke BAAD chalta hai; quit ek dafa
    // rok kar release mukammal karke dobara bulaya jata hai.
    // (Jan 1 2027, item 5: MAIN par Server tab is se bahir
    // hai — us ki sign-in is machine par yaad rehti hai,
    // dekho releaseAllTabSessions / quitReleasePlan.)
    if (!sessionReleaseDone) {
      sessionReleaseDone = true;
      event.preventDefault();
      void releaseAllTabSessions().finally(() => {
        stopAll();
        app.quit();
      });
      return;
    }
    // Always: a counter has no launcher, and its printer
    // service must not stay behind as an orphan holding the
    // port against the next start/update (owner Dec 22).
    stopAll();
  });
}
