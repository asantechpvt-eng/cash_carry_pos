const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { STARTUP_ARG, loginItemSettings, ensureAutoLaunch } = require("./startup.cjs");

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
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "D:\\POS\\Cash & Carry Offline POS.exe");

  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /ensureAutoLaunch\(app, \{ log \}\);/);
  assert.match(main, /const roleCfg = readRoleConfig\(\);/);
  assert.doesNotMatch(main, /ensureAutoLaunch\([\s\S]{0,300}offline-role\.json/);
});

test("installer writes Run entry and actual uninstall removes it", () => {
  const installer = readFileSync(join(__dirname, "build", "installer.nsh"), "utf8");
  assert.match(installer, /WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Cash & Carry Offline POS" '"\$INSTDIR\\Cash & Carry Offline POS\.exe" --startup'/);
  assert.match(installer, /DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Cash & Carry Offline POS"/);
  assert.match(installer, /\$\{ifNot\} \$\{isUpdated\}[\s\S]*DeleteRegValue HKCU/);
});
