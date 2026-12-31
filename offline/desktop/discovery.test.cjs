const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  encodeMainReply, decodeMainReply, encodeDiscoverRequest, decodeDiscoverRequest,
  broadcastAddress, broadcastTargets, unicastTargets, chooseReplyHost,
} = require("./discovery.cjs");

test("main reply round-trips host, port and owner-ready", () => {
  const buf = encodeMainReply({
    host: "192.168.1.10", port: 3100, ownerReady: true,
    version: "1.1.18", updatePort: 3102,
  });
  // Sender address wins over the advertised host (owner Dec 16:
  // advertised virtual-adapter address was unreachable on Wi-Fi).
  assert.deepEqual(decodeMainReply(buf, "192.168.1.10"), {
    host: "192.168.1.10", port: 3100, ownerReady: true, disconnected: false, counterName: null,
    version: "1.1.18", updatePort: 3102, license: null,
  });
  assert.equal(decodeMainReply(buf, "192.168.1.77").host, "192.168.1.77");
  // An older main computer sends no version: counter simply waits.
  const old = decodeMainReply(
    Buffer.from(JSON.stringify({ app: "cash-carry-offline-pos", role: "main", host: "192.168.1.10" })),
    "10.0.0.9",
  );
  assert.equal(old.version, null);
  assert.equal(old.updatePort, null);
});

test("main reply carries the shop license summary for counters (owner Dec 31)", () => {
  const buf = encodeMainReply({
    host: "192.168.1.10", port: 3100, ownerReady: true,
    version: "1.1.206", updatePort: 3102,
    license: { status: "active", plan: "month", daysLeft: 24, expiresAt: 1799000000000, key: "AK1.secret" },
  });
  const found = decodeMainReply(buf, "192.168.1.10");
  // Only the evaluated summary travels — never the key itself.
  assert.deepEqual(found.license, {
    status: "active", plan: "month", daysLeft: 24, expiresAt: 1799000000000,
  });
  // A trial main shows as trial with its own days left.
  const trial = decodeMainReply(encodeMainReply({
    host: "192.168.1.10", port: 3100, ownerReady: true,
    license: { status: "trial", plan: "trial", daysLeft: 3, expiresAt: 1799000000000 },
  }), "192.168.1.10");
  assert.equal(trial.license.status, "trial");
  assert.equal(trial.license.daysLeft, 3);
  // Garbage license shapes clean to null (counter then uses its
  // neutral unlocked fallback, never its own trial clock).
  for (const bad of ["x", 42, { status: "free" }, { status: "active", daysLeft: -1 }, { status: "active" }, null]) {
    const b = encodeMainReply({ host: "192.168.1.10", port: 3100, ownerReady: true, license: bad });
    assert.equal(decodeMainReply(b, "192.168.1.10").license, null, String(JSON.stringify(bad)));
  }
});

test("foreign or broken replies are ignored", () => {
  assert.equal(decodeMainReply(Buffer.from("hello"), "192.168.1.5"), null);
  assert.equal(decodeMainReply(Buffer.from('{"app":"other","role":"main"}'), "192.168.1.5"), null);
});

test("reply without host falls back to the sender address", () => {
  const buf = Buffer.from(JSON.stringify({ app: "cash-carry-offline-pos", role: "main" }));
  assert.equal(decodeMainReply(buf, "192.168.1.44").host, "192.168.1.44");
});

test("counter discovery request carries device identity for its own folder", () => {
  const buf = encodeDiscoverRequest({ deviceId: "pc-a", hostname: "SHOP1", version: "1.0.0" });
  assert.deepEqual(decodeDiscoverRequest(buf), { deviceId: "pc-a", hostname: "SHOP1", version: "1.0.0", account: null });
  assert.deepEqual(decodeDiscoverRequest(Buffer.from("CASHCARRY_MAIN_DISCOVER_V1")), {
    deviceId: null, hostname: null, version: null, account: null,
  });
  assert.equal(decodeDiscoverRequest(Buffer.from("hello")), null);
});

test("subnet broadcast addresses are calculated per interface", () => {
  assert.equal(broadcastAddress("192.168.1.10", "255.255.255.0"), "192.168.1.255");
  assert.equal(broadcastAddress("10.0.5.7", "255.255.0.0"), "10.0.255.255");
  const targets = broadcastTargets({
    eth0: [{ family: "IPv4", internal: false, address: "192.168.1.10", netmask: "255.255.255.0" }],
    lo: [{ family: "IPv4", internal: true, address: "127.0.0.1", netmask: "255.0.0.0" }],
  });
  assert.deepEqual(targets.sort(), ["192.168.1.255", "255.255.255.255"]);
});

test("main advertises the Wi-Fi address, not a virtual adapter (owner Dec 16)", () => {
  const interfaces = {
    "vEthernet (WSL)": [{ family: "IPv4", internal: false, address: "172.20.0.1", netmask: "255.255.240.0" }],
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.1.10", netmask: "255.255.255.0" }],
    "Loopback Pseudo-Interface 1": [{ family: "IPv4", internal: true, address: "127.0.0.1", netmask: "255.0.0.0" }],
  };
  assert.equal(chooseReplyHost(interfaces, "192.168.1.55"), "192.168.1.10");
});

test("unicast sweep covers wired + Wi-Fi + neighbouring subnets (owner Dec 16 wire)", () => {
  const targets = unicastTargets({
    "Wi-Fi": [{ family: "IPv4", internal: false, address: "192.168.1.55", netmask: "255.255.255.0" }],
    "Ethernet": [{ family: 4, internal: false, address: "192.168.0.20", netmask: "255.255.255.0" }],
    "Ethernet 2": [{ family: "IPv4", internal: false, address: "169.254.10.5", netmask: "255.255.0.0" }],
  });
  // Own subnets first: Wi-Fi, wired, cable-without-DHCP.
  assert.ok(targets.includes("192.168.1.10"));
  assert.ok(targets.includes("192.168.0.10"));
  assert.ok(targets.includes("169.254.10.10"));
  assert.ok(!targets.includes("192.168.1.55"));
  assert.ok(targets.indexOf("192.168.0.10") < targets.indexOf("10.0.0.10"));
  // Neighbouring/common shop subnets bhi.
  assert.ok(targets.includes("192.168.2.10"));
  assert.ok(targets.includes("10.0.0.10"));
});

test("owner disconnect reply: disconnected true, ownerReady false (Dec 17)", () => {
  const buf = encodeMainReply({
    host: "192.168.1.10", port: 3100, ownerReady: true,
    counterName: "Counter 1", disconnected: true,
  });
  const found = decodeMainReply(buf, "192.168.1.10");
  assert.equal(found.disconnected, true);
  assert.equal(found.ownerReady, false);
  assert.equal(found.counterName, "Counter 1");
});

test("discovery request carries counter account state, sanitized (Dec 19)", () => {
  const signedIn = encodeDiscoverRequest({
    deviceId: "pc-b", hostname: "SHOP2", version: "1.1.102",
    account: { name: "Owner 3", username: "owner3", signedIn: true },
  });
  assert.deepEqual(decodeDiscoverRequest(signedIn).account, {
    name: "Owner 3", username: "owner3", signedIn: true,
  });
  const signedOut = encodeDiscoverRequest({
    deviceId: "pc-b", account: { name: null, signedIn: false },
  });
  assert.deepEqual(decodeDiscoverRequest(signedOut).account, {
    name: null, username: null, signedIn: false,
  });
  // Garbage account shapes never reach the main computer list.
  for (const account of ["x", 42, { signedIn: "yes" }, { name: "A" }, null]) {
    const buf = encodeDiscoverRequest({ deviceId: "pc-b", account });
    assert.equal(decodeDiscoverRequest(buf).account, null, String(account));
  }
  // Long names are capped; no extra fields ride along.
  const long = encodeDiscoverRequest({
    deviceId: "pc-b",
    account: { name: "N".repeat(200), signedIn: true, password: "secret" },
  });
  const decoded = decodeDiscoverRequest(long).account;
  assert.equal(decoded.name.length, 80);
  assert.deepEqual(Object.keys(decoded).sort(), ["name", "signedIn", "username"]);
});
