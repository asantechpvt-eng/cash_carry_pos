const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { gateDecision, createCounterGate } = require("./counter-gate.cjs");
const {
  parseAccessStore, setAccess, recordBlockedAddress, isAddressBlocked,
} = require("./connected-systems.cjs");

test("gate decision: blocked counter heartbeat only, loopback never blocked", () => {
  const blocked = true;
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/api/health", blocked }), "allow");
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/api/counter-status", blocked }), "allow");
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/api/retail/sales", blocked }), "block");
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/login", blocked }), "block");
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/", blocked }), "block");
  assert.equal(gateDecision({ remoteAddress: "127.0.0.1", url: "/api/retail/sales", blocked }), "allow");
  assert.equal(gateDecision({ remoteAddress: "::1", url: "/api/retail/sales", blocked }), "allow");
  assert.equal(gateDecision({ remoteAddress: "192.168.1.9", url: "/api/retail/sales", blocked: false }), "allow");
});

test("access store: disconnect address persists, follows IP change, reconnect clears", () => {
  let store = setAccess(parseAccessStore(null), "dev-1", false, "Counter 1",
    new Date("2026-12-18T00:00:00Z"), "::ffff:192.168.1.9");
  // Restart of the main computer: file round-trip keeps the block.
  store = parseAccessStore(JSON.stringify(store));
  assert.equal(isAddressBlocked(store, null, "192.168.1.9"), true);
  assert.equal(isAddressBlocked(store, null, "192.168.1.10"), false);
  assert.equal(isAddressBlocked(store, null, "127.0.0.1"), false);
  // Router gives the counter a new IP; discovery heartbeat records
  // it and the gate keeps refusing the same computer.
  store = recordBlockedAddress(store, "dev-1", "192.168.1.21");
  assert.equal(isAddressBlocked(store, null, "192.168.1.21"), true);
  assert.equal(isAddressBlocked(store, null, "192.168.1.9"), true);
  // Legacy disconnect saved without an address: registry address
  // still blocks.
  const legacy = parseAccessStore({ blocked: { "dev-2": { at: null, name: "Counter 2" } } });
  const registry = { counters: { "dev-2": { address: "192.168.1.30" } } };
  assert.equal(isAddressBlocked(legacy, registry, "192.168.1.30"), true);
  // Reconnect restores exactly: no address stays blocked.
  store = setAccess(store, "dev-1", true);
  assert.equal(isAddressBlocked(store, null, "192.168.1.9"), false);
  assert.equal(isAddressBlocked(store, null, "192.168.1.21"), false);
});

function listen(server, host = "127.0.0.1") {
  return new Promise((resolve) => server.listen(0, host, () => resolve(server.address().port)));
}
function get(port, path, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    http.get({ host, port, path }, (res) => {
      let raw = "";
      res.on("data", (d) => { raw += d; });
      res.on("end", () => resolve({ status: res.statusCode, raw }));
    }).on("error", reject);
  });
}

test("gate server: mid-session disconnect blocks API, heartbeat passes, reconnect restores", async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  const upstreamPort = await listen(upstream);
  // The blocked flag is consulted per request exactly as the
  // access file drives it in main.cjs: flip = owner
  // disconnect/reconnect.
  let blocked = false;
  const gate = createCounterGate({
    targetPort: upstreamPort,
    isBlockedAddress: () => blocked,
    // Test client is loopback; treat it as a LAN counter so the
    // real gate path runs (loopback = main computer, never
    // blocked, is covered by the decision test above).
    isLoopback: () => false,
  });
  const gatePort = await listen(gate);
  t.after(() => { gate.close(); upstream.close(); });
  const getLan = (path) => get(gatePort, path);

  // Connected: sale API reaches the POS.
  let r = await getLan( "/api/retail/sales");
  assert.equal(r.status, 200);

  // Owner disconnects mid-session: next API request is refused
  // by the main computer, heartbeat still answers, page shows
  // the disconnected message.
  blocked = true;
  r = await getLan( "/api/retail/sales");
  assert.equal(r.status, 403);
  assert.equal(JSON.parse(r.raw).disconnected, true);
  r = await getLan( "/api/health");
  assert.equal(r.status, 200);
  r = await getLan( "/login");
  assert.equal(r.status, 403);
  assert.match(r.raw, /Main server disconnected/);

  // Owner reconnects: the very next request works again, no
  // restart of either computer, nothing deleted.
  blocked = false;
  r = await getLan( "/api/retail/sales");
  assert.equal(r.status, 200);
});

test("gate server: stamps the real client address over a spoofed header", async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ remoteAddress: req.headers["x-cc-remote-address"] || null }));
  });
  const upstreamPort = await listen(upstream);
  const gate = createCounterGate({
    targetPort: upstreamPort,
    isBlockedAddress: () => false,
    isLoopback: () => false,
  });
  const gatePort = await listen(gate);
  t.after(() => { gate.close(); upstream.close(); });
  const body = await new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port: gatePort,
      path: "/api/auth/login",
      method: "POST",
      headers: { "x-cc-remote-address": "203.0.113.99", "Content-Type": "application/json" },
    }, (res) => {
      let raw = "";
      res.on("data", (d) => { raw += d; });
      res.on("end", () => resolve(raw));
    });
    req.on("error", reject);
    req.end("{}");
  });
  assert.equal(JSON.parse(body).remoteAddress, "127.0.0.1");
});

test("reinstall same computer: list shows blocked, Connect clears the address", () => {
  const { buildSystemsList } = require("./connected-systems.cjs");
  let store = setAccess(parseAccessStore(null), "old-dev", false, "Counter 1",
    new Date(), "192.168.1.9");
  const registry = { counters: {
    "new-dev": { name: "Counter 1", address: "192.168.1.9", lastSeenAt: new Date().toISOString() },
  } };
  const systems = buildSystemsList({ registry, seen: new Map(), access: store });
  assert.equal(systems[0].blocked, true);
  assert.equal(systems[0].connected, false);
  store = setAccess(store, "new-dev", true, null, new Date(), "192.168.1.9");
  assert.equal(isAddressBlocked(store, registry, "192.168.1.9"), false);
});
