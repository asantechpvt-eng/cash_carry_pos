const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { STARTUP_ARG, loginItemSettings, ensureAutoLaunch, ensureWindowsShortcuts } = require("./startup.cjs");
const { STARTUP_ATTEMPTS, shouldHeal, startupReason, shouldExtendStartup, healPlan, launcherReadyToOpen } = require("./startup-heal.cjs");

test("Windows packaged app registers visible startup auto-launch", () => {
  assert.deepEqual(loginItemSettings({
    platform: "win32",
    isPackaged: true,
    execPath: "C:\\Users\\Owner\\AppData\\Local\\Programs\\Cash & Carry Offline POS\\Cash & Carry Offline POS.exe",
  }), {
    openAtLogin: true,
    openAsHidden: false,
    path: "C:\\Users\\Owner\\AppData\\Local\\Programs\\Cash & Carry Offline POS\\Cash & Carry Offline POS.exe",
    args: [STARTUP_ARG],
  });
});

test("dev and non-Windows runs do not touch login items", () => {
  assert.equal(loginItemSettings({ platform: "win32", isPackaged: false, execPath: "x.exe" }), null);
  assert.equal(loginItemSettings({ platform: "linux", isPackaged: true, execPath: "/tmp/app" }), null);
});

test("every boot self-heals the startup path without touching role", () => {
  // Entry pehle se sahi: har boot check, registry write nahi.
  const calls = [];
  const app = {
    isPackaged: true,
    setLoginItemSettings(settings) { calls.push(settings); },
    getLoginItemSettings() { return { openAtLogin: true }; },
  };
  const result = ensureAutoLaunch(app, {
    platform: "win32",
    execPath: "D:\\POS\\Cash & Carry Offline POS.exe",
  });
  assert.equal(result.ok, true);
  assert.equal(result.changed, false);
  assert.equal(calls.length, 0);

  // Entry OFF/delete/purani path (owner Dec 18: system on par
  // app khud nahi khulti thi): boot par khud theek ho jaye.
  let enabled = false;
  const healCalls = [];
  const broken = {
    isPackaged: true,
    setLoginItemSettings(settings) { healCalls.push(settings); enabled = true; },
    getLoginItemSettings() { return { openAtLogin: enabled }; },
  };
  const healed = ensureAutoLaunch(broken, {
    platform: "win32",
    execPath: "D:\\POS\\Cash & Carry Offline POS.exe",
  });
  assert.equal(healed.ok, true);
  assert.equal(healed.changed, true);
  assert.equal(healCalls.length, 1);
  assert.equal(healCalls[0].path, "D:\\POS\\Cash & Carry Offline POS.exe");
  assert.deepEqual(healCalls[0].args, [STARTUP_ARG]);

  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /ensureAutoLaunch\(app, \{/);
  // Version marker gate wapas nahi aayega: check har boot par hai.
  assert.doesNotMatch(main, /\.autolaunch-/);
  assert.match(main, /const roleCfg = readRoleConfig\(\);/);
  assert.doesNotMatch(main, /ensureAutoLaunch\([\s\S]{0,300}offline-role\.json/);
});

test("shortcut click during startup never starts a second boot", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  // Ek waqt mein ek boot; doosra click window samne lata hai.
  assert.match(main, /let bootInFlight = false;/);
  assert.match(main, /if \(bootInFlight\) \{[\s\S]{0,200}showMainWindow\(\);/);
  // Splash shuru se mainWindow hai, click usi ko samne layega.
  assert.match(main, /const splash = splashWindow\(\);[\s\S]{0,300}mainWindow = splash;/);
  // Shortcut/tray/dock click sab ek hi reopen path; window
  // destroyed ho to tray click bhi boot karta hai (audit Dec 18).
  assert.match(main, /app\.on\("second-instance", reopenFromShortcut\);/);
  assert.match(main, /app\.on\("activate", reopenFromShortcut\);/);
  assert.match(main, /tray\.on\("click", \(\) => openPosWindow\(\)\);/);
  assert.match(main, /function openPosWindow\(\) \{\s+if \(quitting\) return;\s+if \(!showMainWindow\(\)\) boot\(\)/);
});

test("installer writes Run entry and actual uninstall removes it", () => {
  const installer = readFileSync(join(__dirname, "build", "installer.nsh"), "utf8");
  assert.match(installer, /WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Cash & Carry Offline POS" '"\$INSTDIR\\Cash & Carry Offline POS\.exe" --startup'/);
  assert.match(installer, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Cash & Carry Offline POS"/);
  assert.match(installer, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*DeleteRegValue HKCU/);
});

test("startup watchdog heals and relaunches instead of hanging on splash", () => {
  assert.equal(STARTUP_ATTEMPTS.length, 2);
  // Pehli boot (update ke baad) 120s: 75s par heal healthy
  // database band karke loop banata tha (owner Dec 18 74s).
  assert.equal(STARTUP_ATTEMPTS[0].waitMs, 90_000);
  assert.ok(STARTUP_ATTEMPTS.slice(1).every((a) => a.waitMs <= 45_000));
  assert.equal(shouldHeal(0), true);
  assert.equal(shouldHeal(1), false);
  const reason = startupReason({
    attempt: 0, label: "first start", launcherAlive: true,
    appPortOpen: false, dbPortOpen: true, printerPortOpen: true, lastStatus: 500,
  });
  assert.match(reason, /launcher=running/);
  assert.match(reason, /dbPort=open/);
  assert.match(reason, /Shop data is safe/);
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /healStartupProcesses/);
  assert.match(main, /Healing and reopening automatically/);
  assert.match(main, /scheduleAutoHeal/);
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  assert.match(launcher, /Database port still closed; healing/);
  assert.match(launcher, /lock_timeout: 10_000/);
});

test("counter retry never sticks: watchdog auto reconnects and updates", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /Counter retry forced: clearing a stuck connection check/);
  assert.match(main, /Counter connection check timed out; reconnecting automatically/);
  assert.match(main, /setInterval\(\(\) => \{ void check\(\); \}, 3_000\)/);
  assert.match(main, /loadUrlTimeout\(mainWindow, `http:\/\/\$\{host\}:\$\{port\}\/`\)/);
  assert.match(main, /counterRetryNow = \(\) => check\(true\)/);
});

test("counter history has no Business Overview paragraph and manual connect is one click with status", () => {
  const dash = readFileSync(join(__dirname, "..", "..", "apps", "app", "app", "retail", "dashboard", "DashboardApp.tsx"), "utf8");
  assert.doesNotMatch(dash, /Business Overview/);
  assert.match(dash, /Session OFF/);
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /Connect to saved main computer/);
  assert.match(main, /Status: waiting for the main computer/);
  assert.match(main, /Automatic checking is still ON/);
});

test("black screen renderer recovery reopens counter and main", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /render-process-gone/);
  assert.match(main, /blank\/black page/);
  assert.match(main, /window stayed unresponsive/);
  assert.match(main, /installRendererRecovery\(mainWindow, "Counter"/);
  assert.match(main, /installRendererRecovery\(mainWindow, "Main"/);
  assert.doesNotMatch(main, /backgroundColor: "#2b0a0a", show: false/); // black window kabhi nahi, branded foran
  assert.match(main, /showWhenReady\(mainWindow, true\)/);
});

test("session close clears Session ON and opening float button stays same screen", () => {
  const easy = readFileSync(join(__dirname, "..", "..", "apps", "app", "app", "retail", "day-close", "EasyDayClose.tsx"), "utf8");
  assert.match(easy, /Shift closed ✓ · Session OFF/);
  assert.match(easy, /Session OFF — open the next session with opening float/);
  // (Owner Dec 31, 2026) Pending/past-day handling removed from
  // the popup entirely — it only ever works on the current shift
  // date now, so the closed-session banner keys off the close
  // alone; there is no past-day branch left to exclude.
  assert.match(easy, /\{closedSession && \(/);
  assert.doesNotMatch(easy, /isPastDay/);
  const counter = readFileSync(join(__dirname, "..", "..", "apps", "app", "app", "retail", "counter", "CounterApp.tsx"), "utf8");
  assert.match(counter, /Session OFF · \$\{tillLabel\(tillCounterNo\)\} · Open Session/);
  assert.match(counter, /onSessionOpened/);
});

test("progressing launcher is never killed mid-migration (5-minute loop)", () => {
  // 80s elapsed, 75s budget, status 5s fresh: extend, do not heal.
  assert.equal(shouldExtendStartup({ elapsedMs: 80_000, timeoutMs: 75_000, launcherAlive: true, statusAgeMs: 5_000 }), true);
  // spawnSync kaam heartbeat rokta hai: 60s purana status bhi
  // progress hai, heal nahi. 120s se purana = asal atakna.
  assert.equal(shouldExtendStartup({ elapsedMs: 80_000, timeoutMs: 75_000, launcherAlive: true, statusAgeMs: 60_000 }), false);
  assert.equal(shouldExtendStartup({ elapsedMs: 200_000, timeoutMs: 120_000, launcherAlive: true, statusAgeMs: 130_000 }), false);
  // Launcher dead: heal immediately.
  assert.equal(shouldExtendStartup({ elapsedMs: 80_000, timeoutMs: 75_000, launcherAlive: false, statusAgeMs: 1_000 }), false);
  // Hard cap 5 minutes even with progress.
  assert.equal(shouldExtendStartup({ elapsedMs: 120_000, timeoutMs: 90_000, launcherAlive: true, statusAgeMs: 1_000 }), false);
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  assert.match(launcher, /fast start/);
  assert.match(launcher, /startup-status\.json/);
  assert.match(launcher, /Startup phase/);
});

test("timeout par Retry screen nahi, app khud heal/reopen hoti hai", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.doesNotMatch(main, /showStartupError/);
  assert.match(main, /function scheduleAutoHeal\(reason\)/);
  assert.match(main, /scheduleAutoHeal\(lastError\?\.message/);
  assert.match(main, /auto heal reopen/);
});

test("Reload/server error screen par atakna nahi, khud reopen", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  // Error page painted nahi mana jata: recovery reload karegi.
  assert.match(main, /couldn't load\|server error\|application error/);
  // Page 500 + server answering: healthy DB heal-kill loop nahi,
  // grace ke baad window khulti hai auto recovery ke liye.
  assert.match(main, /first500At/);
  assert.match(main, /opening window for auto recovery instead of healing/);
  const errPage = readFileSync(join(__dirname, "..", "..", "apps", "app", "app", "error.tsx"), "utf8");
  assert.match(errPage, /ErrorRecovery/);
  assert.match(errPage, /autoRetriesLeft/);
  assert.doesNotMatch(errPage, />Reload</);
  const globalErr = readFileSync(join(__dirname, "..", "..", "apps", "app", "app", "global-error.tsx"), "utf8");
  assert.match(globalErr, /Go to Till/);
});

// Owner Dec 17 Linux app: computer on honay par POS khud khulay,
// AppImage path ke saath (temp mount path kabhi nahi).
test("Linux packaged app writes XDG autostart entry with AppImage path", () => {
  const { mkdtempSync, existsSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { linuxDesktopEntry, linuxAutostartFile } = require("./startup.cjs");
  const home = mkdtempSync(join(tmpdir(), "linux-autostart-"));
  const app = { isPackaged: true };
  const result = ensureAutoLaunch(app, {
    platform: "linux",
    execPath: "/home/owner/CashCarry-Offline-POS-1.1.83.AppImage",
    home,
  });
  assert.equal(result.ok, true);
  const file = linuxAutostartFile(home);
  assert.equal(existsSync(file), true);
  const entry = readFileSync(file, "utf8");
  assert.match(entry, /Exec="\/home\/owner\/CashCarry-Offline-POS-1\.1\.83\.AppImage" --startup/);
  assert.match(entry, /X-GNOME-Autostart-enabled=true/);
  assert.equal(entry, linuxDesktopEntry({
    execPath: "/home/owner/CashCarry-Offline-POS-1.1.83.AppImage",
  }));
  // Dev run kuch nahi likhta.
  const dev = ensureAutoLaunch({ isPackaged: false }, {
    platform: "linux", execPath: "/tmp/app", home,
  });
  assert.equal(dev.skipped, true);
});


test("windows shortcut blank icon self-heal har boot (owner Dec 18)", () => {
  const { mkdtempSync, writeFileSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const installDir = mkdtempSync(join(tmpdir(), "cc-install-"));
  writeFileSync(join(installDir, "icon.ico"), "ico");
  const execPath = join(installDir, "Cash & Carry Offline POS.exe");
  const calls = [];
  const shell = { writeShortcutLink: (link, op, options) => { calls.push({ link, op, options }); return true; } };
  const result = ensureWindowsShortcuts({
    platform: "win32", isPackaged: true, execPath,
    desktopDir: join(installDir, "Desktop"), appDataDir: join(installDir, "Roaming"), shell,
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.op, "replace");
    assert.equal(call.options.target, execPath);
    assert.equal(call.options.icon, join(installDir, "icon.ico"));
    assert.equal(call.options.iconIndex, 0);
    assert.match(call.link, /Cash & Carry Offline POS\.lnk$/);
  }
  // Linux/dev par kuch nahi hota.
  assert.equal(ensureWindowsShortcuts({ platform: "linux", isPackaged: true, execPath, shell }).skipped, true);
  assert.equal(ensureWindowsShortcuts({ platform: "win32", isPackaged: false, execPath, shell }).skipped, true);
});

test("heal healthy database band nahi karta, sirf POS restart (74s loop)", () => {
  assert.deepEqual(healPlan({ dbAnswering: true }), { stopDatabase: false, restartLauncher: true });
  assert.deepEqual(healPlan({ dbAnswering: false }), { stopDatabase: true, restartLauncher: true });
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /pg_isready/);
  assert.match(main, /Database is healthy; heal keeps it running/);
  assert.match(main, /if \(plan\.stopDatabase && pgCtl/);
  // Window pehle: auto-launch/shortcut heal timer mein, splash
  // se pehle synchronous nahi.
  assert.match(main, /setTimeout\(\(\) => \{\s+ensureAutoLaunch\(app, \{/);
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  // ANALYZE boot ke raste mein nahi, background mein.
  assert.doesNotMatch(launcher, /await client\.query\("ANALYZE"\)/);
  assert.match(launcher, /Database statistics refreshed in the background/);
});

test("fast open: POS app database ke saath parallel, window ready par (58s cold start)", () => {
  const boot = 1_000_000;
  assert.equal(launcherReadyToOpen({ msg: "POS ready to open.", at: boot + 5000 }, boot), true);
  assert.equal(launcherReadyToOpen({ msg: "Starting database", at: boot + 5000 }, boot), false);
  assert.equal(launcherReadyToOpen({ msg: "POS ready to open.", at: boot - 60_000 }, boot), false);
  assert.equal(launcherReadyToOpen(null, boot), false);
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  // App spawn database setup se PEHLE (parallel), ready log seed ke baad.
  const spawnAt = launcher.indexOf("app = spawnApp(earlyEnv)");
  const setupAt = launcher.indexOf("await setupDatabase()");
  const readyAt = launcher.indexOf('log("POS ready to open.")');
  assert.ok(spawnAt > 0 && setupAt > spawnAt && readyAt > setupAt);
  assert.match(launcher, /checkpoint_timeout=1min -c max_wal_size=64MB/);
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /launcherReadyToOpen\(st, BOOT_STARTED_AT\)/);
});

test("permanent fast open: cached ready, healthy database never tree-killed", () => {
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  assert.match(launcher, /startup-ready\.json/);
  assert.match(launcher, /verifyCachedReadyState/);
  assert.match(launcher, /opening without repeating database load/);
  assert.match(launcher, /readyCached/);
  assert.match(launcher, /CHECKPOINT/);
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /killLauncherOnly/);
  assert.match(main, /preserveDatabase: dbPortOpen/);
  assert.match(main, /preserveDatabase: !plan\.stopDatabase/);
  assert.match(main, /healthy database stays running/);
  assert.doesNotMatch(main, /reloading page only/);
});
