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
