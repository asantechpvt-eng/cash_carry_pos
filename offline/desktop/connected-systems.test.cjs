const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseAccessStore, isBlocked, setAccess, buildSystemsList,
} = require("./connected-systems.cjs");

test("access store: disconnect blocks, connect unblocks, survives parse", () => {
  let store = parseAccessStore(null);
  assert.equal(isBlocked(store, "dev-1"), false);
  store = setAccess(store, "dev-1", false, "Counter 1", new Date("2026-12-17T15:00:00Z"));
  assert.equal(isBlocked(store, "dev-1"), true);
  const reloaded = parseAccessStore(JSON.stringify(store));
  assert.equal(isBlocked(reloaded, "dev-1"), true);
  assert.equal(reloaded.blocked["dev-1"].name, "Counter 1");
  store = setAccess(reloaded, "dev-1", true);
  assert.equal(isBlocked(store, "dev-1"), false);
  assert.equal(isBlocked(parseAccessStore("not json"), "dev-1"), false);
});

test("systems list: connected window, blocked, registry + live merge", () => {
  const now = Date.parse("2026-12-17T15:00:00Z");
  const registry = { counters: {
    "dev-1": { name: "Counter 1", hostname: "SHOP-PC1", address: "192.168.1.9", version: "1.1.77", lastSeenAt: "2026-12-17T14:00:00Z" },
    "dev-2": { name: "Counter 2", hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.77", lastSeenAt: "2026-12-17T14:59:00Z" },
  } };
  const seen = new Map([
    ["dev-1", { hostname: "SHOP-PC1", address: "192.168.1.21", version: "1.1.79", lastSeenAt: now - 3_000 }],
    ["dev-2", { hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.79", lastSeenAt: now - 3_000 }],
  ]);
  const access = setAccess(parseAccessStore(null), "dev-2", false, "Counter 2");
  const systems = buildSystemsList({ registry, seen, access, now });
  assert.equal(systems.length, 2);
  // Counter 1 seen 3s ago: connected, live IP/version win.
  assert.deepEqual(
    { name: systems[0].name, connected: systems[0].connected, blocked: systems[0].blocked, address: systems[0].address, version: systems[0].version },
    { name: "Counter 1", connected: true, blocked: false, address: "192.168.1.21", version: "1.1.79" },
  );
  // Counter 2 seen but owner disconnected it: not connected, blocked.
  assert.equal(systems[1].connected, false);
  assert.equal(systems[1].blocked, true);
  // Stale sighting is not connected.
  const stale = buildSystemsList({
    registry, access: parseAccessStore(null), now,
    seen: new Map([["dev-1", { lastSeenAt: now - 60_000 }]]),
  });
  assert.equal(stale[0].connected, false);
});
