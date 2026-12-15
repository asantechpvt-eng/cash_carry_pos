// Cash & Carry Offline POS — Windows desktop app (owner Dec 15, 2026:
// ".exe wali file bnni thi action mn"). One installed app starts
// everything on the counter PC: the local PostgreSQL database
// (bundled, data in %APPDATA%\CashCarryOfflinePOS — updates never
// delete it), the embedded printer service (POS-80 raw printing
// inside this app, no separate printer app) and the POS itself.
// No internet is needed to sell.

const { app, BrowserWindow, dialog, shell, Menu } = require("electron");
let autoUpdater = null;
try { ({ autoUpdater } = require("electron-updater")); } catch { /* dev run */ }
const VERSION = app.getVersion();
const { spawn, spawnSync } = require("node:child_process");
const { existsSync, mkdirSync, appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const http = require("node:http");

const APP_PORT = 3100;
const PG_PORT = 55432;
const PRINTER_PORT = 8080;

// resources/ in the installed app; offline/desktop/../../ in the repo.
const RES = app.isPackaged
  ? process.resourcesPath
  : join(__dirname, "..", "..", "offline", "dist", "win-stage", "resources");

const DATA_DIR = join(app.getPath("appData"), "CashCarryOfflinePOS");
const LOG_FILE = join(DATA_DIR, "offline-pos.log");

let launcher = null;
let mainWindow = null;
let quitting = false;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(LOG_FILE, line);
  } catch { /* log is best-effort */ }
  console.log(msg);
}

function waitForApp(timeoutMs = 180_000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const req = http.get(
        { host: "127.0.0.1", port: APP_PORT, path: "/login", timeout: 3000 },
        (res) => {
          res.resume();
          if (res.statusCode && res.statusCode < 500) return resolve();
          retry();
        },
      );
      req.on("error", retry);
      req.on("timeout", () => { req.destroy(); retry(); });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        return reject(new Error("POS app did not start in time. See offline-pos.log in the app data folder."));
      }
      setTimeout(tryOnce, 1000);
    };
    tryOnce();
  });
}

function startLauncher() {
  const launcherPath = join(RES, "offline", "launcher.mjs");
  const env = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "1",
    OFFLINE_NODE: process.execPath,
    OFFLINE_DATA_DIR: join(DATA_DIR, "data"),
    OFFLINE_ENV_FILE: join(DATA_DIR, ".env.local"),
    OFFLINE_SEED_DIR: DATA_DIR,
    OFFLINE_PG_BIN: join(RES, "pgsql", "bin"),
    OFFLINE_APP_SERVER: join(RES, "app", "apps", "app", "server.js"),
    OFFLINE_APP_PORT: String(APP_PORT),
    OFFLINE_PG_PORT: String(PG_PORT),
    OFFLINE_PRINTER_PORT: String(PRINTER_PORT),
  };
  log(`Starting offline POS (resources: ${RES})`);
  launcher = spawn(process.execPath, [launcherPath], {
    cwd: RES,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  launcher.stdout.on("data", (d) => log(String(d).trimEnd()));
  launcher.stderr.on("data", (d) => log(String(d).trimEnd()));
  launcher.on("exit", (code) => {
    log(`Launcher exited with code ${code}`);
    if (!quitting) {
      dialog.showErrorBox(
        "Cash & Carry Offline POS",
        "The POS stopped unexpectedly. Please start it again.\n" +
          `Details are in:\n${LOG_FILE}`,
      );
      app.quit();
    }
  });
}

function stopAll() {
  quitting = true;
  // Stop the database cleanly first, then the launcher tree.
  const pgCtl = join(RES, "pgsql", "bin", "pg_ctl.exe");
  const pgData = join(DATA_DIR, "data", "pgdata");
  if (existsSync(pgCtl) && existsSync(join(pgData, "PG_VERSION"))) {
    spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
      timeout: 30_000,
      windowsHide: true,
    });
  }
  if (launcher && launcher.pid) {
    spawnSync("taskkill", ["/PID", String(launcher.pid), "/T", "/F"], {
      windowsHide: true,
    });
    launcher = null;
  }
}

function splashWindow() {
  const win = new BrowserWindow({
    width: 520,
    height: 320,
    resizable: false,
    autoHideMenuBar: true,
    title: `Cash & Carry Offline POS v${VERSION}`,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  win.loadURL(
    "data:text/html;charset=utf-8," +
      encodeURIComponent(
        `<body style="font-family:Segoe UI,Arial,sans-serif;background:#0f3d1e;color:#fff;
          display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0">
          <h1 style="margin:0 0 8px">Cash &amp; Carry Offline POS</h1><p style="opacity:.7;margin:0 0 6px">Version ${VERSION}</p>
          <p style="opacity:.85;margin:0">Starting database, printer and counter…</p>
          <p style="opacity:.6;font-size:13px">First start takes a little longer.</p>
        </body>`,
      ),
  );
  return win;
}

function checkForUpdates(manual) {
  if (!autoUpdater || !app.isPackaged) {
    if (manual) dialog.showMessageBox({ message: `Version ${VERSION}. Update check runs in the installed app.` });
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.once("update-available", (info) => {
    dialog.showMessageBox({ message: `Update ${info.version} found — downloading. Your shop data stays safe.` });
  });
  autoUpdater.once("update-not-available", () => {
    if (manual) dialog.showMessageBox({ message: `Version ${VERSION} — the app is up to date.` });
  });
  autoUpdater.once("update-downloaded", async (info) => {
    const r = await dialog.showMessageBox({
      type: "question", buttons: ["Update now", "Later"], defaultId: 0,
      message: `Update ${info.version} is ready. Install now? Shop data will not be deleted and the app opens straight to login.`,
    });
    if (r.response === 0) { stopAll(); autoUpdater.quitAndInstall(false, true); }
  });
  autoUpdater.once("error", (e) => {
    log(`Update check: ${e.message}`);
    if (manual) dialog.showMessageBox({ message: "Could not check for updates — please check the internet connection." });
  });
  autoUpdater.checkForUpdates().catch((e) => log(`Update: ${e.message}`));
}

function syncNow(manual) {
  const worker = join(RES, "offline", "sync-worker.mjs");
  const script = `import(${JSON.stringify("file:///" + worker.replace(/\\/g, "/"))}).then(async (m) => {
    const r = await m.runSync({ adminUrl: process.env.OFFLINE_ADMIN_URL, dataDir: process.env.OFFLINE_DATA_HOME });
    console.log(JSON.stringify(r));
  }).catch((e) => { console.error(e.message); process.exit(1); });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: RES, windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1",
      OFFLINE_DATA_HOME: DATA_DIR,
      OFFLINE_ADMIN_URL: `postgres://postgres@127.0.0.1:${PG_PORT}/cash_carry_offline` },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => log(`[sync] ${String(d).trim()}`));
  child.on("close", () => {
    lastSyncRunAt = Date.now();
    installMenu();
    log(`[sync] ${out.trim()}`);
    if (manual) {
      let msg = "Sync complete.";
      try {
        const r = JSON.parse(out.trim().split("\n").pop());
        msg = r.ok
          ? `Sync complete. Pending: ${r.pending ?? 0}.`
          : "Sync is not set up yet — place sync-config.json in the app data folder first (owner token).";
      } catch { msg = "Sync could not run — please check the internet connection. Bills are safe and sync will retry."; }
      dialog.showMessageBox({ message: msg });
    }
  });
}

const SYNC_SETTINGS_FILE = () => join(DATA_DIR, "sync-settings.json");
let syncTimer = null;
let lastSyncRunAt = null;
function syncSettings() {
  try {
    const raw = JSON.parse(readFileSync(SYNC_SETTINGS_FILE(), "utf8"));
    return {
      autoSync: raw.autoSync !== false,
      intervalMinutes: [1,5,10,15,30,60].includes(raw.intervalMinutes) ? raw.intervalMinutes : 5,
    };
  } catch { return { autoSync: true, intervalMinutes: 5 }; }
}
function saveSyncSettings(next) {
  writeFileSync(SYNC_SETTINGS_FILE(), JSON.stringify(next, null, 2));
  scheduleSync();
  installMenu();
}
function scheduleSync() {
  if (syncTimer) clearInterval(syncTimer);
  const s = syncSettings();
  if (!s.autoSync) return;
  syncTimer = setInterval(() => syncNow(false), s.intervalMinutes * 60 * 1000);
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
      { label: "Sync Now", click: () => syncNow(true) },
      { label: s.autoSync ? `Auto Sync: ON (every ${s.intervalMinutes} min${nextIn !== null ? `, next in ~${nextIn} min` : ""})` : "Auto Sync: OFF",
        click: () => saveSyncSettings({ ...s, autoSync: !s.autoSync }) },
      { label: "Auto Sync Interval", submenu: [1,5,10,15,30,60].map((m) => ({
          label: `${m} minutes`, type: "radio", checked: s.intervalMinutes === m,
          click: () => saveSyncSettings({ ...s, intervalMinutes: m }),
        })) },
      { type: "separator" },
      { label: "Exit", click: () => app.quit() },
    ]},
  ]));
}


// Owner architecture Dec 15: ONE main (owner) PC runs the server and
// database; every counter connects to it over the shop LAN. If the
// main PC is off, counters show a professional "Main server is off"
// screen and cannot sell. Role is set in
// %APPDATA%\CashCarryOfflinePOS\offline-role.json:
//   {"role":"main"}  or  {"role":"counter","mainHost":"192.168.1.10"}
function offlineRole() {
  try {
    const cfg = JSON.parse(readFileSync(join(DATA_DIR, "offline-role.json"), "utf8"));
    if (cfg.role === "counter" && cfg.mainHost) return cfg;
  } catch { /* default main */ }
  return { role: "main" };
}

function mainServerOffHtml() {
  return "data:text/html;charset=utf-8," + encodeURIComponent(
    `<body style="font-family:Segoe UI,Arial,sans-serif;background:#0f3d1e;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;padding:24px">
      <h1 style="margin:0 0 10px;font-size:34px">Main server is off</h1>
      <p style="opacity:.85;margin:0 0 8px;font-size:16px">Please switch on the main (owner) computer and log in to the owner account.</p>
      <p style="opacity:.6;margin:0;font-size:13px">This counter will connect automatically. Waiting…</p>
    </body>`);
}

async function bootCounter(cfg) {
  mainWindow = new BrowserWindow({
    width: 1400, height: 900, autoHideMenuBar: true,
    title: `Cash & Carry Offline POS v${VERSION}`,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  mainWindow.maximize();
  installMenu();
  const mainUrl = `http://${cfg.mainHost}:${APP_PORT}/`;
  let connected = false;
  const check = () => {
    const req = http.get({ host: cfg.mainHost, port: APP_PORT, path: "/login", timeout: 3000 }, (res) => {
      res.resume();
      if (res.statusCode && res.statusCode < 500) {
        if (!connected) { connected = true; mainWindow.loadURL(mainUrl); }
      } else if (connected) { connected = false; mainWindow.loadURL(mainServerOffHtml()); }
    });
    req.on("error", () => {
      if (connected || !mainWindow.webContents.getURL().startsWith("data:")) {
        connected = false; mainWindow.loadURL(mainServerOffHtml());
      }
    });
    req.on("timeout", () => req.destroy());
  };
  await mainWindow.loadURL(mainServerOffHtml());
  check();
  setInterval(check, 3000);
}

async function boot() {
  const roleCfg = offlineRole();
  if (roleCfg.role === "counter") { mkdirSync(DATA_DIR, { recursive: true }); return bootCounter(roleCfg); }
  mkdirSync(DATA_DIR, { recursive: true });
  const splash = splashWindow();
  startLauncher();
  try {
    await waitForApp();
  } catch (e) {
    dialog.showErrorBox("Cash & Carry Offline POS", String(e.message || e));
    stopAll();
    app.quit();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    autoHideMenuBar: true,
    title: `Cash & Carry Offline POS v${VERSION}`,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  mainWindow.maximize();
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  installMenu();
  await mainWindow.loadURL(`http://127.0.0.1:${APP_PORT}/`);
  checkForUpdates(false);
  syncNow(false);
  scheduleSync();
  // Net wapas aate hi immediate sync: poll server reachability.
  let wasOnline = true;
  setInterval(() => {
    http.get({ host: "cashcarry.asanaipos.com", port: 443, path: "/login", timeout: 4000 }, () => {})
      .on("error", () => { wasOnline = false; });
    // Simple online edge: navigator-style check via DNS-free fetch is
    // covered by sync itself failing safe; interval sync retries.
    if (!wasOnline) { wasOnline = true; syncNow(false); }
  }, 60 * 1000);
  splash.close();
  log("POS counter open.");
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(boot);
  app.on("window-all-closed", () => {
    stopAll();
    app.quit();
  });
  app.on("before-quit", () => {
    if (launcher) stopAll();
  });
}
