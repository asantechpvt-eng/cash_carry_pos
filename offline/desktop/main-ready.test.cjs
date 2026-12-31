// Counter-connect readiness (owner Dec 31, 2026): the Server ID
// sign-in on the main computer must open the counter gate exactly
// like the owner sign-in does — a 1.1.199 counter stuck on
// "Waiting for the main system" while the main ran 1.1.200 with
// the Server account signed in is the regression pinned here.
// Pure helpers are unit-tested; main.cjs wiring is source-guarded
// like the other desktop tests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { mainReadyFromMe, pickMainReady } = require("./main-ready.cjs");

const main = readFileSync(join(__dirname, "main.cjs"), "utf8");

test("owner sign-in opens the gate (original Dec 15 rule)", () => {
  const hit = mainReadyFromMe({ role: "owner", isServerAccount: false, name: "Waqas", username: "waqas" });
  assert.equal(hit.ready, true);
  assert.deepEqual(hit.account, { name: "Waqas", username: "waqas" });
});

test("Server account sign-in opens the gate (the 1.1.200 shop bug)", () => {
  const hit = mainReadyFromMe({ role: "server", isServerAccount: true, name: "Server", username: "server" });
  assert.equal(hit.ready, true);
  assert.deepEqual(hit.account, { name: "Server", username: "server" });
});

test("counter account signed in on the main PC does NOT open the gate", () => {
  for (const me of [
    { role: "counter", isServerAccount: false },
    { role: "cashier", isServerAccount: false },
    { role: "manager", isServerAccount: false },
    { role: null, isServerAccount: false },
    null,
    undefined,
    {},
  ]) {
    assert.equal(mainReadyFromMe(me).ready, false, JSON.stringify(me));
    assert.equal(mainReadyFromMe(me).account, null);
  }
});

test("pickMainReady: any tab counts, owner wins over server, none = closed", () => {
  const counter = { role: "counter", isServerAccount: false };
  const server = { role: "server", isServerAccount: true, name: "Server", username: "server" };
  const owner = { role: "owner", isServerAccount: false, name: "Waqas", username: "waqas" };
  assert.equal(pickMainReady([null, counter]).ready, false);
  assert.equal(pickMainReady([]).ready, false);
  assert.equal(pickMainReady([null, server]).ready, true);
  assert.deepEqual(pickMainReady([server, owner]).account, { name: "Waqas", username: "waqas" });
  assert.deepEqual(pickMainReady([owner, server]).account, { name: "Waqas", username: "waqas" });
  assert.deepEqual(pickMainReady([counter, server]).account, { name: "Server", username: "server" });
});

test("main.cjs wiring: readiness goes through pickMainReady and reads isServerAccount", () => {
  assert.match(main, /require\("\.\/main-ready\.cjs"\)/);
  assert.match(main, /pickMainReady\(/);
  assert.match(main, /isServerAccount/);
  // The old owner-only line must be gone from the refresh path.
  assert.doesNotMatch(main, /ownerReady = me\.role === "owner"/);
  assert.doesNotMatch(main, /ownerReady = role2 === "owner"/);
});

test("session release wiring: tab close releases, quit releases all before stopAll", () => {
  assert.match(main, /async function releaseTabSession\(tabId\)/);
  assert.match(main, /\/api\/auth\/logout/);
  // Tab close: release runs before the view is destroyed.
  const closeAt = main.indexOf('if (decision.action === "close")');
  const releaseAt = main.indexOf("await releaseTabSession(decision.tabId)");
  assert.ok(closeAt > -1 && releaseAt > closeAt, "closeTabFlow must release the closing tab");
  // Quit: release is gated once and stopAll runs after it.
  assert.match(main, /sessionReleaseDone/);
  assert.match(main, /releaseAllTabSessions\(\)\.finally/);
});
