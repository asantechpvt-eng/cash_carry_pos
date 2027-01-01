// Desktop tabs (owner Dec 31, 2026): pure state machine in
// tabs.cjs (partitions, labels, switch, close guard) plus the
// main.cjs / preload / package wiring that gives every tab its
// own Electron session partition.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  PRIMARY_TAB_ID,
  partitionFor,
  primaryLabel,
  createTabs,
  tabLabel,
  tabBarModel,
  addTab,
  switchTab,
  setTabUserName,
  requestCloseTab,
  closeNeedsWarning,
  quitReleasePlan,
} = require("./tabs.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
const preload = readFileSync(join(__dirname, "preload.cjs"), "utf8");
const pkg = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf8"));

test("partitions: persist:tab-<id>, unique per tab, stable", () => {
  assert.equal(partitionFor(1), "persist:tab-1");
  assert.equal(partitionFor(2), "persist:tab-2");
  const state = createTabs({ role: "main" });
  const a = addTab(state);
  const b = addTab(state);
  const partitions = [PRIMARY_TAB_ID, a.id, b.id].map(partitionFor);
  assert.deepEqual(partitions, ["persist:tab-1", "persist:tab-2", "persist:tab-3"]);
  assert.equal(new Set(partitions).size, 3);
  // Same id always maps to the same partition (login survives).
  assert.equal(partitionFor(a.id), partitions[1]);
  // Bad ids never produce a shared/default partition.
  assert.equal(partitionFor(0), null);
  assert.equal(partitionFor(-1), null);
  assert.equal(partitionFor("x"), null);
  assert.equal(partitionFor(1.5), null);
});

test("first tab is the role tab: Server on main, Counter on counter", () => {
  assert.equal(primaryLabel("main"), "Server");
  assert.equal(primaryLabel("counter"), "Counter");
  const mainState = createTabs({ role: "main" });
  assert.equal(mainState.tabs.length, 1);
  assert.equal(mainState.tabs[0].primary, true);
  assert.equal(tabLabel(mainState, mainState.tabs[0]), "Server");
  assert.equal(mainState.activeId, PRIMARY_TAB_ID);
  const counterState = createTabs({ role: "counter" });
  assert.equal(tabLabel(counterState, counterState.tabs[0]), "Counter");
  // No role yet (setup) is never labelled Server.
  assert.equal(tabLabel(createTabs({}), createTabs({}).tabs[0]), "Counter");
});

test("new tabs: positional labels — Tab 2, Tab 3; user name never labels", () => {
  const state = createTabs({ role: "main" });
  const tab = addTab(state);
  assert.equal(tabLabel(state, tab), "Tab 2");
  const third = addTab(state);
  assert.equal(tabLabel(state, third), "Tab 3");
  // Signing in no longer renames the tab (owner's positional
  // order) — the name is only recorded as state.
  assert.equal(setTabUserName(state, tab.id, "  Waqas  "), true);
  assert.equal(tabLabel(state, tab), "Tab 2");
  assert.equal(setTabUserName(state, tab.id, null), true);
  assert.equal(tabLabel(state, tab), "Tab 2");
  // The primary tab never takes a user name.
  assert.equal(setTabUserName(state, PRIMARY_TAB_ID, "Waqas"), false);
  assert.equal(tabLabel(state, state.tabs[0]), "Server");
  assert.equal(setTabUserName(state, 999, "Ghost"), false);
});

test("close + reopen: numbers renumber by position, never climb (no Tab 5)", () => {
  const state = createTabs({ role: "main" });
  const a = addTab(state);
  const b = addTab(state);
  const c = addTab(state);
  assert.deepEqual(tabBarModel(state).map((t) => t.label),
    ["Server", "Tab 2", "Tab 3", "Tab 4"]);
  // Close the middle tabs: the rest renumber by position.
  requestCloseTab(state, a.id);
  assert.deepEqual(tabBarModel(state).map((t) => t.label),
    ["Server", "Tab 2", "Tab 3"]);
  requestCloseTab(state, b.id);
  assert.deepEqual(tabBarModel(state).map((t) => t.label),
    ["Server", "Tab 2"]);
  // A fresh tab takes the NEXT POSITION (Tab 3) — never the
  // climbed internal id the old label showed ("Tab 5").
  const fresh = addTab(state);
  assert.equal(tabLabel(state, fresh), "Tab 3");
  // …but its login partition is brand new: a reopened tab never
  // inherits a closed tab's session.
  assert.notEqual(partitionFor(fresh.id), partitionFor(a.id));
  assert.notEqual(partitionFor(fresh.id), partitionFor(b.id));
  assert.notEqual(partitionFor(fresh.id), partitionFor(c.id));
});

test("switch: active tab changes, unknown id is a no-op, nothing reloads", () => {
  const state = createTabs({ role: "counter" });
  const a = addTab(state);
  const b = addTab(state);
  assert.equal(state.activeId, b.id); // a fresh tab opens active
  assert.equal(switchTab(state, a.id), true);
  assert.equal(state.activeId, a.id);
  assert.equal(switchTab(state, PRIMARY_TAB_ID), true);
  assert.equal(state.activeId, PRIMARY_TAB_ID);
  assert.equal(switchTab(state, 999), false);
  assert.equal(state.activeId, PRIMARY_TAB_ID);
  // Switching never adds/removes tabs.
  assert.equal(state.tabs.length, 3);
  const model = tabBarModel(state);
  assert.deepEqual(model.map((t) => t.active), [true, false, false]);
  assert.deepEqual(model.map((t) => t.label), ["Counter", "Tab 2", "Tab 3"]);
});

test("server tab close guard: warning first, state untouched until confirmed", () => {
  const state = createTabs({ role: "main" });
  addTab(state);
  assert.equal(closeNeedsWarning(state, PRIMARY_TAB_ID), true);
  const ask = requestCloseTab(state, PRIMARY_TAB_ID);
  assert.deepEqual(ask, { action: "confirm", reason: "server" });
  // Nothing closed and nothing switched while asking.
  assert.equal(state.tabs.length, 2);
  assert.equal(state.activeId, 2);
  const done = requestCloseTab(state, PRIMARY_TAB_ID, { confirmed: true });
  assert.deepEqual(done, { action: "close-window", tabId: PRIMARY_TAB_ID });
});

test("counter tab and extra tabs close with no warning", () => {
  const counter = createTabs({ role: "counter" });
  assert.equal(closeNeedsWarning(counter, PRIMARY_TAB_ID), false);
  assert.deepEqual(requestCloseTab(counter, PRIMARY_TAB_ID),
    { action: "close-window", tabId: PRIMARY_TAB_ID });

  const state = createTabs({ role: "main" });
  const a = addTab(state);
  const b = addTab(state);
  assert.equal(closeNeedsWarning(state, a.id), false);
  // Closing an inactive extra tab keeps the active tab.
  const closedA = requestCloseTab(state, a.id);
  assert.deepEqual(closedA, { action: "close", tabId: a.id, activeId: b.id });
  assert.equal(state.tabs.length, 2);
  // Closing the active extra tab activates the previous tab.
  const closedB = requestCloseTab(state, b.id);
  assert.deepEqual(closedB, { action: "close", tabId: b.id, activeId: PRIMARY_TAB_ID });
  assert.equal(state.activeId, PRIMARY_TAB_ID);
  assert.equal(state.tabs.length, 1);
  // Unknown tab: no-op.
  assert.deepEqual(requestCloseTab(state, 999), { action: "none" });
  assert.equal(state.tabs.length, 1);
});

test("main.cjs wiring: tab bar view, per-tab partitions, no reload on switch", () => {
  assert.match(main, /const \{ createTabs, addTab, switchTab, setTabUserName, requestCloseTab, partitionFor, quitReleasePlan \} = require\("\.\/tabs\.cjs"\);/);
  assert.match(main, /WebContentsView/);
  // Primary tab (the window itself) runs on the first partition.
  assert.match(main, /partition: partitionFor\(PRIMARY_TAB_ID\)/);
  // Every extra tab view gets its own partition from the state machine.
  assert.match(main, /partition: partitionFor\(tab\.id\)/);
  // Tab bar actions come in on dedicated IPC channels.
  assert.match(main, /ipcMain\.on\("tabs:new-tab", \(event\) => \{/);
  assert.match(main, /ipcMain\.on\("tabs:switch-tab", \(event, id\) => \{/);
  assert.match(main, /ipcMain\.on\("tabs:close-tab", \(event, id\) => \{/);
  // Only the tab chrome views themselves (the full bar and the
  // collapsed handle) may drive the tabs — never a POS page.
  assert.match(main, /if \(event\.sender === host\.bar\.webContents\) return host;/);
  assert.match(main, /if \(host\.handle && event\.sender === host\.handle\.webContents\) return host;/);
  // Switching only shows/hides views — no loadURL in the switch path.
  const show = main.slice(main.indexOf("function showActiveTab"), main.indexOf("function layoutTabHost"));
  assert.match(show, /setVisible/);
  assert.doesNotMatch(show, /loadURL/);
  // Server close warning text (English UI).
  assert.match(main, /Closing the Server tab will disconnect all counters from this computer\./);
  assert.match(main, /dialog\.showMessageBox\(win, \{/);
  // Only the main machine's primary partition is marked as the
  // Server tab, so only its login form prefills `server`.
  assert.match(main, /cc_server_tab/);
  assert.match(main, /session\s*\n?\s*\.fromPartition\(partitionFor\(PRIMARY_TAB_ID\)\)/);
  assert.match(main, /if \(role === "main"\) \{/);
  // Tabs attach to both POS windows, never to the setup window.
  const counter = main.slice(main.indexOf("async function bootCounter"), main.indexOf("function firewallRuleMissing"));
  assert.match(counter, /attachTabBar\(mainWindow, \{ role: "counter"/);
  const bootInner = main.slice(main.indexOf("async function bootInner"));
  assert.match(bootInner, /attachTabBar\(mainWindow, \{ role: "main"/);
  const setup = main.slice(main.indexOf("async function bootSetup"), main.indexOf("function startDiscoveryResponder"));
  assert.doesNotMatch(setup, /attachTabBar/);
});

test("preload exposes the tab bar bridge; package ships tabs.cjs", () => {
  assert.match(preload, /offlineTabs/);
  assert.match(preload, /ipcRenderer\.send\("tabs:new-tab"\)/);
  assert.match(preload, /ipcRenderer\.send\("tabs:switch-tab", id\)/);
  assert.match(preload, /ipcRenderer\.send\("tabs:close-tab", id\)/);
  assert.match(preload, /ipcRenderer\.on\("tabs:state"/);
  assert.ok(pkg.build.files.includes("tabs.cjs"));
});

// ── Item 5 (owner Jan 1 2027): quit keeps ONLY the Server
// tab's login, and only on the main computer. ──
test("quit release plan: main keeps the Server tab, releases the rest", () => {
  const state = createTabs({ role: "main" });
  addTab(state);
  addTab(state);
  const plan = quitReleasePlan(state);
  assert.deepEqual(plan.keep, [PRIMARY_TAB_ID]);
  assert.deepEqual(plan.release, [2, 3]);
});

test("quit release plan: a counter releases every tab, keeps none", () => {
  const state = createTabs({ role: "counter" });
  addTab(state);
  const plan = quitReleasePlan(state);
  assert.deepEqual(plan.keep, []);
  assert.deepEqual(plan.release, [PRIMARY_TAB_ID, 2]);
});

test("quit release plan: main with only the Server tab keeps it, releases nothing", () => {
  const plan = quitReleasePlan(createTabs({ role: "main" }));
  assert.deepEqual(plan.keep, [PRIMARY_TAB_ID]);
  assert.deepEqual(plan.release, []);
});

// ── Item 5, point 2: closing/logging out of an EXTRA tab can
// never close the window — only the primary tab is the window. ──
test("closing an extra tab never returns the close-window action", () => {
  const state = createTabs({ role: "main" });
  const extra = addTab(state);
  const decision = requestCloseTab(state, extra.id, { confirmed: true });
  assert.equal(decision.action, "close");
  assert.equal(state.tabs.length, 1);
  assert.equal(state.tabs[0].id, PRIMARY_TAB_ID);
});
