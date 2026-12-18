// Owner Dec 16: Update click ke baad client ko kuch na karna pare.
// Guard: oneClick NSIS (no Choose Installation Options wizard),
// per-user (no admin prompt), silent quitAndInstall with relaunch,
// and no dialog anywhere in the update flow.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const pkg = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf8"));
const main = readFileSync(join(__dirname, "main.cjs"), "utf8");

test("installer is oneClick per-user, data never deleted", () => {
  assert.equal(pkg.build.nsis.oneClick, true);
  assert.equal(pkg.build.nsis.perMachine, false);
  assert.equal(pkg.build.nsis.allowToChangeInstallationDirectory, undefined);
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkg.build.nsis.runAfterFinish, true);
});

test("update installs silently and relaunches, no dialog", () => {
  assert.match(main, /autoUpdater\.quitAndInstall\(true, true\)/);
  assert.doesNotMatch(main, /quitAndInstall\(false/);
  const flow = main.slice(main.indexOf("function checkForUpdates"), main.indexOf("function syncNow"));
  assert.doesNotMatch(flow, /dialog\.showMessageBox/);
  // Manual click arms auto-install; background check never restarts.
  assert.match(main, /if \(manual\) updateInstallArmed = true/);
  assert.match(main, /if \(updateInstallArmed\) installUpdateSilently\(\)/);
});

test("duplicate old install entry cleaned, data untouched (owner Dec 16)", () => {
  assert.equal(pkg.build.nsis.include, "build/installer.nsh");
  assert.equal(pkg.build.appId, "com.asanaipos.cashcarry.offline");
  assert.equal(pkg.build.productName, "Cash & Carry Offline POS");
  const nsh = readFileSync(join(__dirname, "build/installer.nsh"), "utf8");
  // Both hives scanned by exact display name; own entry skipped.
  assert.match(nsh, /CleanupOldCashCarryInstall HKCU/);
  assert.match(nsh, /CleanupOldCashCarryInstall HKLM/);
  assert.match(nsh, /StrCmp \$2 "Cash & Carry Offline POS"/);
  assert.match(nsh, /StrCmp \$3 \$INSTDIR/);
  // Old uninstaller silent; stale entry removed; shortcut recreated.
  assert.match(nsh, /ExecWait '\$4 \/S --updated _\?=\$3'/);
  assert.match(nsh, /DeleteRegKey/);
  assert.match(nsh, /CreateShortCut "\$DESKTOP\\Cash & Carry Offline POS\.lnk"/);
  // Owner Dec 18 blank shortcut icon: explicit icon.ico (install
  // folder mein ship), purana shortcut delete, shell refresh.
  assert.match(nsh, /CreateShortCut "\$DESKTOP\\Cash & Carry Offline POS\.lnk" "\$INSTDIR\\Cash & Carry Offline POS\.exe" "" "\$INSTDIR\\icon\.ico" 0/);
  assert.match(nsh, /CreateShortCut "\$SMPROGRAMS\\Cash & Carry Offline POS\\Cash & Carry Offline POS\.lnk" "\$INSTDIR\\Cash & Carry Offline POS\.exe" "" "\$INSTDIR\\icon\.ico" 0/);
  assert.match(nsh, /Delete "\$DESKTOP\\Cash & Carry Offline POS\.lnk"/);
  assert.match(nsh, /SHChangeNotify/);
  assert.deepEqual(pkg.build.win.extraFiles, [{ from: "build/icon.ico", to: "icon.ico" }]);
  // App boot par bhi shortcut self-heal (purana blank icon theek).
  assert.match(main, /ensureWindowsShortcuts\(\{/);
  // Data folder is never deleted by the installer script.
  assert.doesNotMatch(nsh, /RMDir.*CashCarryOfflinePOS/);
  // Data folder kabhi delete nahi; uninstall par sirf role setting.
  assert.doesNotMatch(nsh, /RMDir.*APPDATA/);
  assert.doesNotMatch(nsh, /Delete.*CashCarryOfflinePOS\\data/);
});

test("counter waiting screen always has Retry, Back/reset role, Update (owner Dec 16)", () => {
  const off = main.slice(main.indexOf("function mainServerOffHtml"), main.indexOf("function probeMain"));
  assert.match(off, /Retry connection/);
  assert.match(off, /counterRetry\(\)/);
  assert.match(off, /Back — change computer role/);
  assert.match(off, /resetRole\(\)/);
  assert.match(off, /Check for update/);
  assert.match(main, /ipcMain\.handle\("offline:reset-role"/);
  assert.match(main, /ipcMain\.handle\("offline:counter-retry"/);
  assert.match(main, /counterRetryNow = \(\) => check\(true\)/);
});

test("uninstall resets role only, fresh install asks Main/Counter, data safe (owner Dec 16)", () => {
  const nsh = readFileSync(join(__dirname, "build/installer.nsh"), "utf8");
  assert.match(nsh, /!macro customUnInstall/);
  assert.match(nsh, /\$\{ifNot\} \$\{isUpdated\}/);
  assert.match(nsh, /Delete "\$APPDATA\\CashCarryOfflinePOS\\offline-role\.json"/);
  // Sirf role setting; data folder kabhi delete nahi.
  assert.doesNotMatch(nsh, /RMDir.*CashCarryOfflinePOS/);
  assert.doesNotMatch(nsh, /Delete.*\\data\\/);
  // Audit Dec 18: device identity uninstall par kabhi delete
  // nahi — owner disconnect bypass nahi hoga.
  assert.doesNotMatch(nsh, /Delete[^\n]*device-identity/);
  assert.match(main, /DEVICE_IDENTITY_FILE_NAME/);
  assert.match(main, /mergeDeviceIdentity\(readRawRoleConfig\(\), readRawDeviceIdentity\(\)\)/);
  assert.match(main, /if \(cfg\?\.deviceId\) writeDeviceIdentity\(cfg\.deviceId\);/);
  // Role na ho to pehli screen Main/Counter, purani auto-main nahi.
  assert.match(main, /Fresh install \(or role reset\): pehli screen hamesha/);
  assert.doesNotMatch(main, /already holds shop data is the main computer/);
});

test("LAN package-ready retry + reconnect/login trigger (owner Dec 16)", () => {
  // Main: package ready na ho to har minute retry, ready par stop.
  assert.match(main, /servablePackage\(dir, VERSION, platform\)/);
  assert.match(main, /setInterval\(\(\) => \{\s+void ensurePackage\(\)\.then\(\(done\) => \{ if \(done\) clearInterval\(retry\); \}\);/);
  assert.match(main, /Update package v\$\{VERSION\} \(\$\{platform\}\) ready for counters/);
  // Counter: reconnect par pending yaad rehta hai, lekin
  // reconnect akela update trigger NAHI (audit Dec 18: mid-bill
  // install). Sirf safe moment — not connected / waiting /
  // login screen — update shuru karta hai.
  assert.match(main, /const reconnected = reachable && !wasReachable && everConnected/);
  assert.match(main, /pendingLanUpdate = true/);
  assert.doesNotMatch(main, /pendingLanUpdate \|\|/, "pending update mid-bill kabhi nahi");
  assert.match(main, /const safeMoment = isLanUpdateSafeMoment\(\{ connectedHost, everConnected, url \}\);/);
  assert.doesNotMatch(main, /safeMoment = [^\n]*reconnected/, "reconnect mid-bill update kabhi nahi");
  const loop = readFileSync(join(__dirname, "counter-loop.cjs"), "utf8");
  assert.match(loop, /current\.startsWith\("data:"\) \|\| current\.includes\("\/login"\)/);
  // Package-not-ready par cooldown reset: agla check phir koshish.
  assert.match(main, /lastLanAttemptAt = 0; \/\/ package may appear any moment/);
});

test("offline build queue keeps only newest run and stale runs cannot publish", () => {
  const workflow = readFileSync(join(__dirname, "..", "..", ".github", "workflows", "offline-exe.yml"), "utf8");
  assert.match(workflow, /concurrency:\s+group: offline-exe-\$\{\{ github\.ref \}\}\s+cancel-in-progress: true/);
  assert.equal((workflow.match(/Superseded by \$mainSha; skipping/g) || []).length, 3);
});

test("feed update helper se install + reopen, 30s race nahi (owner Dec 18)", () => {
  // Downloaded installer helper ko milta hai: app exit wait,
  // silent install, exe start — runAfterFinish par akela bharosa
  // nahi, installer fail ho to bhi app dobara khulegi.
  assert.match(main, /downloadedUpdateFile = downloadedFile \|\| null;/);
  assert.match(main, /IS_WINDOWS && downloadedUpdateFile && existsSync\(downloadedUpdateFile\)/);
  assert.match(main, /buildUpdateHelperCmd\(\{\s+pid: process\.pid, installer: downloadedUpdateFile, exePath: process\.execPath,\s+\}\)/);
  // Purana 30s watchdog installer ke beech purani app relaunch
  // karke single-instance lock se nayi app rok deta tha.
  assert.doesNotMatch(main, /Update installer did not close the app/);
});

test("update screen phanse to counter wapas khulta hai (owner Dec 16)", () => {
  assert.match(main, /updatingScreenShown = true/);
  assert.match(main, /reopening the counter screen/);
  assert.match(main, /await mainWindow\.loadURL\(backUrl\)/);
});

test("differential update blockmap feed mein jata hai (poori exe nahi)", () => {
  assert.equal(pkg.build.nsis.differentialPackage, true);
  const workflow = readFileSync(join(__dirname, "..", "..", ".github", "workflows", "offline-exe.yml"), "utf8");
  assert.match(workflow, /blockMapSize/);
  assert.match(workflow, /offline\/desktop\/dist\/\*\.exe\.blockmap/);
  assert.match(workflow, /blockmap = \$\(if \(\$blockmap\)/);
});

test("black screen kabhi nahi: helper wscript hidden, printer PowerShell hidden (owner Dec 19)", () => {
  // cmd.exe detached = kaali findstr window poore update tak.
  assert.doesNotMatch(main, /spawn\("cmd\.exe"/);
  assert.equal((main.match(/spawn\("wscript\.exe", \["\/\/B", "\/\/Nologo", vbsFile\]/g) || []).length, 2);
  // Counter/setup window show:false dark nahi — foran branded.
  assert.doesNotMatch(main, /backgroundColor: "#2b0a0a", show: false/);
  const printer = readFileSync(join(__dirname, "..", "printer.mjs"), "utf8");
  assert.doesNotMatch(printer, /powershell\.exe", \["-NoProfile", "-NonInteractive", "-Command"/);
  assert.match(printer, /RAW_WORKER_PS\], \{ stdio: \["pipe", "pipe", "pipe"\], windowsHide: true \}/);
  const launcher = readFileSync(join(__dirname, "..", "launcher.mjs"), "utf8");
  assert.match(launcher, /appArgs, \{\s+cwd: appCwd,\s+windowsHide: true,/);
});
