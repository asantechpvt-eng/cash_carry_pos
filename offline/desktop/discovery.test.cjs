const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  encodeMainReply, decodeMainReply, broadcastAddress, broadcastTargets,
} = require("./discovery.cjs");

test("main reply round-trips host, port and owner-ready", () => {
  const buf = encodeMainReply({ host: "192.168.1.10", port: 3100, ownerReady: true });
  assert.deepEqual(decodeMainReply(buf, "10.0.0.9"), {
    host: "192.168.1.10", port: 3100, ownerReady: true,
  });
});

test("foreign or broken replies are ignored", () => {
  assert.equal(decodeMainReply(Buffer.from("hello"), "192.168.1.5"), null);
  assert.equal(decodeMainReply(Buffer.from('{"app":"other","role":"main"}'), "192.168.1.5"), null);
});

test("reply without host falls back to the sender address", () => {
  const buf = Buffer.from(JSON.stringify({ app: "cash-carry-offline-pos", role: "main" }));
  assert.equal(decodeMainReply(buf, "192.168.1.44").host, "192.168.1.44");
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
