// Audit Dec 18 desktop-shell guards: counter loop cancellation,
// mid-bill LAN update, feed recheck, tray/setup window, sweep
// throttle. Pure helpers are unit-tested; main.cjs wiring is
// source-guarded like the other desktop tests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  SWEEP_INTERVAL_MS,
  FEED_UPDATE_RECHECK_MS,
  MAIN_OFF_POPUP_GRACE_MS,
  createLoopGeneration,
  isLanUpdateSafeMoment,
  sweepDue,
  shouldShowMainOffPopup,
  shouldProbeLastKnownMain,
} = require("./counter-loop.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");

test("loop generation: cancel and re-boot make the old loop stale", () => {
  const token = createLoopGeneration();
  const first = token.next();
  assert.equal(token.isCurrent(first), true);
  // Role reset cancels without a new loop.
  token.cancel();
  assert.equal(token.isCurrent(first), false);
  // Re-boot starts a new generation; the old one stays stale.
  const second = token.next();
  assert.equal(token.isCurrent(second), true);
  assert.equal(token.isCurrent(first), false);
  const third = token.next();
  assert.equal(token.isCurrent(second), false);
  assert.equal(token.isCurrent(third), true);
});

test("counter loop timer is stored, cleared on reset/choose/re-boot", () => {
  // Timer module-level hai, bootCounter ke andar gum nahi hota.
  assert.match(main, /let counterLoopTimer = null;/);
  assert.match(main, /counterLoopTimer = setInterval\(\(\) => \{ void check\(\); \}, 3_000\);/);
  assert.doesNotMatch(main, /const loopTimer = setInterval/);
  const stop = main.slice(main.indexOf("function stopCounterLoop"), main.indexOf("let counterConnectedHost"));
  assert.match(stop, /counterLoopGeneration\.cancel\(\);/);
  assert.match(stop, /clearInterval\(counterLoopTimer\);/);
  assert.match(stop, /counterLoopTimer = null;/);
  assert.match(stop, /counterRetryNow = null;/);
  assert.match(stop, /counterSetManualMain = null;/);
  // Har re-boot path purana loop pehle cancel karta hai.
  const reset = main.slice(main.indexOf('ipcMain.handle("offline:reset-role"'), main.indexOf('ipcMain.handle("offline:counter-retry"'));
  assert.match(reset, /stopCounterLoop\(\);/);
  const choose = main.slice(main.indexOf('ipcMain.handle("offline:choose-role"'), main.indexOf('ipcMain.handle("offline:reset-role"'));
  assert.match(choose, /stopCounterLoop\(\);/);
  const setup = main.slice(main.indexOf("async function bootSetup"), main.indexOf("function startDiscoveryResponder"));
  assert.match(setup, /stopCounterLoop\(\);/);
  const counter = main.slice(main.indexOf("async function bootCounter"), main.indexOf("function firewallRuleMissing"));
  assert.match(counter, /stopCounterLoop\(\);\s+const loopGeneration = counterLoopGeneration\.next\(\);/);
  const bootInner = main.slice(main.indexOf("async function bootInner"), main.indexOf("app.disableHardwareAcceleration"));
  assert.match(bootInner, /if \(roleCfg\.role === "counter"\) return bootCounter\(roleCfg\);\s+stopCounterLoop\(\);/);
  // Stale loop check/checkOnce mein no-op hai.
  assert.match(counter, /const check = async \(force = false\) => \{\s+if \(loopStale\(\)\) return;/);
  assert.ok((counter.match(/loopStale\(\)/g) || []).length >= 6);
});

test("LAN update safe moment: reconnect mid-bill is never safe", () => {
  // Bill screen khuli, connection wapas aaya: update NAHI.
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: "192.168.1.8", url: "http://192.168.1.8:3100/",
  }), false);
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: "192.168.1.8", url: "http://192.168.1.8:3100/retail/till",
  }), false);
  // Login screen / waiting screen / not yet connected: safe.
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: "192.168.1.8", url: "http://192.168.1.8:3100/login",
  }), true);
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: "192.168.1.8", url: "data:text/html;charset=utf-8,waiting",
  }), true);
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: null, everConnected: false, url: "http://192.168.1.8:3100/",
  }), true);
  // Watchdog ne connectedHost null kiya lekin bill screen khuli
  // hai (everConnected): safe NAHI.
  assert.equal(isLanUpdateSafeMoment({
    connectedHost: null, everConnected: true, url: "http://192.168.1.8:3100/",
  }), false);
  // main.cjs reconnect ko safeMoment mein nahi milata; pending
  // yaad rehta hai agle safe moment ke liye.
  assert.match(main, /const safeMoment = isLanUpdateSafeMoment\(\{ connectedHost, everConnected, url \}\);/);
  assert.doesNotMatch(main, /safeMoment = [^\n]*reconnected/);
  assert.match(main, /if \(reconnected && found && compareVersions\(found\.version, VERSION\) > 0\) \{\s+pendingLanUpdate = true;/);
});

test("feed update rechecked every 6 hours, background only", () => {
  assert.equal(FEED_UPDATE_RECHECK_MS, 6 * 60 * 60 * 1000);
  const schedule = main.slice(main.indexOf("function scheduleFeedUpdateRecheck"), main.indexOf("function startLanUpdateServer"));
  // Background check kabhi arm/install nahi karta.
  assert.match(schedule, /checkForUpdates\(false\);/);
  assert.doesNotMatch(schedule, /checkForUpdates\(true\)/);
  assert.doesNotMatch(schedule, /updateInstallArmed = true/);
  assert.doesNotMatch(schedule, /installUpdateSilently/);
  assert.match(schedule, /FEED_UPDATE_RECHECK_MS\);/);
  // Main aur counter dono par schedule hota hai, ek hi timer.
  assert.ok((main.match(/scheduleFeedUpdateRecheck\(\);/g) || []).length >= 2);
  assert.match(main, /if \(feedUpdateTimer\) return;/);
});

test("tray Open POS boots when the window is gone; setup never windowless", () => {
  const open = main.slice(main.indexOf("function openPosWindow"), main.indexOf("function installTray"));
  assert.match(open, /if \(!showMainWindow\(\)\) boot\(\)/);
  assert.match(main, /\{ label: "Open POS", click: \(\) => openPosWindow\(\) \}/);
  assert.match(main, /tray\.on\("click", \(\) => openPosWindow\(\)\);/);
  // Shortcut bhi wahi path.
  assert.match(main, /app\.on\("second-instance", reopenFromShortcut\);/);
  const reopen = main.slice(main.indexOf("const reopenFromShortcut"), main.indexOf('app.on("second-instance"'));
  assert.match(reopen, /openPosWindow\(\);/);
  // Setup window close = tray warm / minimize, gaib nahi.
  const setup = main.slice(main.indexOf("async function bootSetup"), main.indexOf("function startDiscoveryResponder"));
  assert.match(setup, /keepWarmOnClose\(mainWindow\);/);
  assert.match(setup, /installTray\(\);/);
  // Role reset ke baad currentRole stale "main" nahi rehta.
  assert.match(main, /let currentRole = null;/);
  assert.doesNotMatch(main, /let currentRole = "main";/);
  assert.match(setup, /currentRole = null;/);
  const reset = main.slice(main.indexOf('ipcMain.handle("offline:reset-role"'), main.indexOf('ipcMain.handle("offline:counter-retry"'));
  assert.match(reset, /currentRole = null;/);
});

test("main-off popup: grace ke baad, sirf connected counter par (owner Dec 23)", () => {
  assert.equal(MAIN_OFF_POPUP_GRACE_MS, 10_000);
  const lost = 100_000;
  // Blip: grace ke andar popup nahi, bill screen rehti hai.
  assert.equal(shouldShowMainOffPopup({
    everConnected: true, disconnectedByOwner: false,
    popupShown: false, lostSince: lost, now: lost + 9_999,
  }), false);
  // Grace guzar gaya, main phir bhi band: popup.
  assert.equal(shouldShowMainOffPopup({
    everConnected: true, disconnectedByOwner: false,
    popupShown: false, lostSince: lost, now: lost + 10_000,
  }), true);
  // Boot/waiting counter: popup nahi (full off screen pehle se hai).
  assert.equal(shouldShowMainOffPopup({
    everConnected: false, disconnectedByOwner: false,
    popupShown: false, lostSince: lost, now: lost + 60_000,
  }), false);
  // Owner ka explicit disconnect: ye popup nahi, apni screen hai.
  assert.equal(shouldShowMainOffPopup({
    everConnected: true, disconnectedByOwner: true,
    popupShown: false, lostSince: lost, now: lost + 60_000,
  }), false);
  // Popup pehle se up: dobara load nahi.
  assert.equal(shouldShowMainOffPopup({
    everConnected: true, disconnectedByOwner: false,
    popupShown: true, lostSince: lost, now: lost + 60_000,
  }), false);
  // Loss tracking abhi shuru nahi hua (lostSince 0): popup nahi.
  assert.equal(shouldShowMainOffPopup({
    everConnected: true, disconnectedByOwner: false,
    popupShown: false, lostSince: 0, now: lost + 60_000,
  }), false);
});

test("main-off popup wiring: screen, showOff grace, reconnect reopen", () => {
  // Popup screen ka asal text pin hai.
  assert.match(main, /function mainComputerDisconnectedHtml\(\)/);
  const popup = main.slice(main.indexOf("function mainComputerDisconnectedHtml"), main.indexOf("function probeMain"));
  assert.match(popup, /<h1>Main computer disconnected<\/h1>/);
  assert.match(popup, /Your current bill is saved on this counter/);
  assert.match(popup, /will open by itself when the main computer connects again/);
  assert.match(popup, /window\.offlineSetup\.counterRetry\(\)/);
  assert.match(popup, /window\.offlineSetup\.resetRole\(\)/);
  // Owner-disconnect screen se alag rakha hai.
  assert.match(main, /function mainServerDisconnectedHtml\(counterName = ""\)/);
  // showOff: everConnected par grace + popup, draft safe note.
  const counter = main.slice(main.indexOf("async function bootCounter"), main.indexOf("function firewallRuleMissing"));
  assert.match(counter, /let mainLostSince = 0;/);
  assert.match(counter, /let mainOffPopupShown = false;/);
  assert.match(counter, /if \(!mainLostSince\) mainLostSince = Date\.now\(\);/);
  assert.match(counter, /shouldShowMainOffPopup\(\{\s+everConnected, disconnectedByOwner,/);
  assert.match(counter, /mainOffPopupShown = true;\s+connectedHost = null;/);
  assert.match(counter, /mainComputerDisconnectedHtml\(\)/);
  // Reconnect: popup flag saaf, ready block POS dobara load karta
  // hai kyunke popup par connectedHost null tha.
  assert.match(counter, /if \(reachable\) \{\s+mainLostSince = 0;\s+if \(mainOffPopupShown\) \{\s+mainOffPopupShown = false;/);
  assert.match(counter, /Main computer is back; reopening the POS on this counter\./);
  // Owner disconnect popup state ko saaf karke apni screen leta hai.
  assert.match(counter, /disconnectedByOwner = true;\s+everConnected = false;\s+mainLostSince = 0;\s+mainOffPopupShown = false;/);
});

test("discovery sweep throttled to once per 30s while waiting", () => {
  assert.equal(SWEEP_INTERVAL_MS, 30_000);
  assert.equal(sweepDue(0, 1_000), true); // first check sweeps at once
  assert.equal(sweepDue(10_000, 10_000 + 29_999), false);
  assert.equal(sweepDue(10_000, 10_000 + 30_000), true);
  assert.equal(sweepDue(10_000, 10_000 + 60_000), true);
  // Broadcast + saved host har cycle discoverMain ke andar hai;
  // sweep sirf throttle se guzar kar jata hai.
  assert.match(main, /const sweep = connectedHost === null && sweepDue\(lastSweepAt, Date\.now\(\)\);/);
  assert.match(main, /if \(sweep\) lastSweepAt = Date\.now\(\);/);
  assert.match(main, /let found = await discoverMain\(cfg, cfg\.mainHost \? 2500 : 6000, sweep\);/);
  const discover = main.slice(main.indexOf("function discoverMain"), main.indexOf("function mainServerLoadingHtml"));
  assert.match(discover, /for \(const target of broadcastTargets\(interfaces\)\) send\(target\);/);
  assert.match(discover, /if \(cfg\.mainHost\) send\(cfg\.mainHost\);/);
  assert.match(discover, /if \(sweep\) \{/);
});

test("connected counter: discovery lost par direct probe pehle (owner Dec 25, Counter 2)", () => {
  // Connected tha, discovery is dafa khamosh: saved main ko direct
  // HTTP probe karna hai, disconnected flow nahi chalana.
  assert.equal(shouldProbeLastKnownMain({
    found: null, connectedHost: "192.168.1.50", everConnected: true,
  }), true);
  // Discovery mil gaya: probe ki zaroorat nahi.
  assert.equal(shouldProbeLastKnownMain({
    found: { host: "192.168.1.50" }, connectedHost: "192.168.1.50", everConnected: true,
  }), false);
  // Boot/waiting counter (kabhi connect nahi hua): koi fallback
  // nahi — Dec 15 rule: saved address akela saboot nahi.
  assert.equal(shouldProbeLastKnownMain({
    found: null, connectedHost: null, everConnected: false,
  }), false);
  assert.equal(shouldProbeLastKnownMain({
    found: null, connectedHost: "192.168.1.50", everConnected: false,
  }), false);
  // main.cjs wiring: probe sirf connected branch mein, probeMain
  // (HTTP /api/health) se, aur kamyab probe par found wapas banta
  // hai taake showOff/grace start hi na ho.
  assert.match(main, /shouldProbeLastKnownMain\(\{ found, connectedHost, everConnected \}\)/);
  assert.match(main, /await probeMain\(connectedHost, APP_PORT\)/);
});
