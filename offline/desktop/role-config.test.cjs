const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseRoleConfig,
  roleConfigFor,
  resetRoleConfig,
} = require("./role-config.cjs");

// C8 guard (mix audit Dec 17): switching role must never drop
// the deviceId — the owner disconnect on the main computer is
// keyed by it, and a fresh id would register as a new counter.
test("C8 deviceId survives counter -> main -> counter and reset", () => {
  const mint = () => "minted-id";
  const counter = roleConfigFor("counter", null, mint);
  assert.deepEqual(counter, { role: "counter", deviceId: "minted-id" });

  const asMain = roleConfigFor("main", JSON.stringify(counter), mint);
  assert.equal(asMain.role, "main");
  assert.equal(asMain.deviceId, "minted-id");

  const backToCounter = roleConfigFor("counter", JSON.stringify(asMain), () => "other-id");
  assert.equal(backToCounter.role, "counter");
  assert.equal(backToCounter.deviceId, "minted-id");

  const reset = resetRoleConfig(JSON.stringify(backToCounter));
  assert.deepEqual(reset, { deviceId: "minted-id" });

  const rechosen = roleConfigFor("counter", JSON.stringify(reset), () => "other-id");
  assert.equal(rechosen.deviceId, "minted-id");

  // Saved main host / counter name ride along a role switch.
  const withHost = roleConfigFor(
    "main",
    JSON.stringify({ role: "counter", deviceId: "d1", mainHost: "192.168.1.5", counterName: "Counter 1" }),
    mint,
  );
  assert.equal(withHost.deviceId, "d1");
  assert.equal(withHost.mainHost, "192.168.1.5");
  assert.equal(withHost.counterName, "Counter 1");

  assert.equal(parseRoleConfig("not json"), null);
  assert.equal(parseRoleConfig(JSON.stringify({ role: "bogus" })), null);
  assert.deepEqual(parseRoleConfig(JSON.stringify({ deviceId: "d2" })), { deviceId: "d2" });
});
