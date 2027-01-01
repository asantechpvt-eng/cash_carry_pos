// Tab strip rules (owner Jan 1 2027, item 5) — source pins for
// the three points the pure state machines cannot prove alone:
//  1. The strip belongs to the whole app: the collapsed handle
//     is ALWAYS present (never a null layout), and the desktop
//     chrome is re-raised above every tab view, so no tab's
//     page can ever cover it — the road back to the Server tab
//     is never blocked.
//  2. Logout never closes the software: the only logout call in
//     the desktop main process is the deliberate session
//     release (tab close / app quit), and no tab IPC handler
//     quits the app. Quitting happens only from the window /
//     tray Exit path.
//  3. At quit, the release honours the keep-plan: the Server
//     tab's sign-in survives on the main computer.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { computeTabLayout } = require("./tab-bar-layout.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8").replace(/\r\n/g, "\n");

test("collapsed layout always yields the handle pill, expanded always the bar", () => {
  const collapsed = computeTabLayout({ width: 1366, height: 768, expanded: false });
  assert.ok(collapsed.handle, "collapsed: the handle must always be there");
  assert.equal(collapsed.bar, null);
  assert.ok(collapsed.handle.width > 0 && collapsed.handle.height > 0);
  const expanded = computeTabLayout({ width: 1366, height: 768, expanded: true });
  assert.ok(expanded.bar, "expanded: the full bar shows");
  assert.equal(expanded.handle, null);
});

test("the chrome is re-raised above tab views on every tab show", () => {
  assert.match(main, /function raiseTabChrome\(host\)/);
  const show = main.slice(main.indexOf("function showActiveTab"), main.indexOf("function layoutTabHost"));
  assert.match(show, /raiseTabChrome\(host\)/);
  const raise = main.slice(main.indexOf("function raiseTabChrome"), main.indexOf("function layoutTabHost"));
  assert.match(raise, /removeChildView\(chrome\)/);
  assert.match(raise, /addChildView\(chrome\)/);
});

test("quit release honours the keep-plan (Server tab survives on main)", () => {
  assert.match(main, /quitReleasePlan/);
  const release = main.slice(main.indexOf("async function releaseAllTabSessions"), main.indexOf("async function closeTabFlow"));
  assert.match(release, /quitReleasePlan\(state\)\.keep/);
  assert.match(release, /!keep\.has\(id\)/);
});

test("no tab IPC handler quits the app; logout lives only in the session release", () => {
  const ipc = main.slice(main.indexOf('ipcMain.on("tabs:new-tab"'), main.indexOf("function attachTabBar"));
  assert.doesNotMatch(ipc, /app\.quit/);
  const logoutHits = main.split("/api/auth/logout").length - 1;
  assert.equal(logoutHits, 1, "the desktop calls logout only from releaseTabSession");
});
