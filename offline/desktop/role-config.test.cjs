const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseRoleConfig,
  roleConfigFor,
  resetRoleConfig,
  DEVICE_IDENTITY_FILE_NAME,
  parseDeviceIdentity,
  deviceIdentityFor,
  mergeDeviceIdentity,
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

// Audit Dec 18: uninstall deletes the role file only. The
// deviceId in its own identity file must survive, so an owner
// disconnect cannot be bypassed by uninstall + reinstall, while
// a fresh install still asks Main/Counter (no role invented).
test("deviceId survives uninstall via identity file fallback", () => {
  assert.equal(DEVICE_IDENTITY_FILE_NAME, "device-identity.json");
  assert.deepEqual(deviceIdentityFor("d1"), { deviceId: "d1" });
  assert.equal(deviceIdentityFor(""), null);
  assert.equal(deviceIdentityFor(null), null);
  assert.equal(parseDeviceIdentity('{"deviceId":"d1"}'), "d1");
  assert.equal(parseDeviceIdentity("not json"), null);
  assert.equal(parseDeviceIdentity('{"deviceId":""}'), null);
  assert.equal(parseDeviceIdentity(null), null);

  // Uninstall ke baad: role file gayi, identity file baaki.
  const afterUninstall = mergeDeviceIdentity(null, '{"deviceId":"d1"}');
  assert.deepEqual(afterUninstall, { deviceId: "d1" });
  // Role nahi invent hota: fresh install Main/Counter poochega,
  // lekin counter choose karte hi wahi pehchan milegi.
  const rechosen = roleConfigFor(
    "counter", JSON.stringify(afterUninstall), () => "fresh-id",
  );
  assert.deepEqual(rechosen, { role: "counter", deviceId: "d1" });

  // Role file ka apna deviceId pehle; identity sirf fallback.
  assert.deepEqual(
    mergeDeviceIdentity('{"role":"counter","deviceId":"d2"}', '{"deviceId":"d1"}'),
    { role: "counter", deviceId: "d2" },
  );
  assert.deepEqual(
    mergeDeviceIdentity('{"role":"main"}', '{"deviceId":"d1"}'),
    { role: "main", deviceId: "d1" },
  );
  // Bilkul fresh computer: kuch nahi, pehli choice screen.
  assert.equal(mergeDeviceIdentity(null, null), null);
});
