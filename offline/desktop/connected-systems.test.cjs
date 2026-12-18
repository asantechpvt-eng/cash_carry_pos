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

test("systems list: Counter 3, 4 dynamic; duplicate counter name flagged (Dec 18)", () => {
  const now = Date.parse("2026-12-18T10:00:00Z");
  const registry = { counters: {
    "dev-1": { name: "Counter 1", hostname: "SHOP-PC1", address: "192.168.1.9", version: "1.1.87", lastSeenAt: "2026-12-18T09:59:57Z" },
    "dev-2": { name: "Counter 2", hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.87", lastSeenAt: "2026-12-18T09:59:57Z" },
    "dev-3": { name: "Counter 3", hostname: "SHOP-PC3", address: "192.168.1.11", version: "1.1.87", lastSeenAt: "2026-12-18T09:59:57Z" },
    "dev-4": { name: "Counter 4", hostname: "SHOP-PC4", address: "192.168.1.12", version: "1.1.87", lastSeenAt: "2026-12-18T09:59:57Z" },
  } };
  const systems = buildSystemsList({ registry, seen: new Map(), access: parseAccessStore(null), now });
  assert.deepEqual(systems.map((s) => s.name), ["Counter 1", "Counter 2", "Counter 3", "Counter 4"]);
  assert.ok(systems.every((s) => s.connected && !s.blocked && !s.duplicateName));
  // Cloned identity: two computers both named Counter 3 — both
  // flagged, Counter 1/2 untouched.
  const cloned = { counters: {
    ...registry.counters,
    "dev-3clone": { name: "Counter 3", hostname: "SHOP-PC3B", address: "192.168.1.13", version: "1.1.87", lastSeenAt: "2026-12-18T09:59:57Z" },
  } };
  const flagged = buildSystemsList({ registry: cloned, seen: new Map(), access: parseAccessStore(null), now });
  const dupes = flagged.filter((s) => s.duplicateName);
  assert.equal(dupes.length, 2);
  assert.ok(dupes.every((s) => s.name === "Counter 3"));
  assert.equal(flagged.find((s) => s.name === "Counter 1").duplicateName, false);
});

test("systems list: account state separate from connected (Dec 19)", () => {
  const now = Date.parse("2026-12-19T00:30:00Z");
  const registry = { counters: {
    "dev-1": { name: "Counter 1", hostname: "SHOP-PC1", address: "192.168.1.9", version: "1.1.102", lastSeenAt: "2026-12-19T00:29:57Z" },
    "dev-2": { name: "Counter 2", hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.102", lastSeenAt: "2026-12-19T00:29:57Z" },
    "dev-3": { name: "Counter 3", hostname: "SHOP-PC3", address: "192.168.1.11", version: "1.1.97", lastSeenAt: "2026-12-19T00:29:57Z" },
  } };
  const seen = new Map([
    ["dev-1", { lastSeenAt: now - 3_000, account: { name: "Owner 3", username: "owner3", signedIn: true } }],
    // The owner Dec 19 case: computer connected, screen signed out.
    ["dev-2", { lastSeenAt: now - 3_000, account: { name: null, signedIn: false } }],
    // Older counter app: no account in heartbeat = unknown, not signed out.
    ["dev-3", { lastSeenAt: now - 3_000 }],
  ]);
  const systems = buildSystemsList({ registry, seen, access: parseAccessStore(null), now });
  assert.equal(systems[0].connected, true);
  assert.equal(systems[0].accountSignedIn, true);
  assert.equal(systems[0].accountName, "Owner 3");
  assert.equal(systems[0].accountUsername, "owner3");
  assert.equal(systems[1].connected, true);
  assert.equal(systems[1].accountSignedIn, false);
  assert.equal(systems[1].accountName, null);
  assert.equal(systems[2].connected, true);
  assert.equal(systems[2].accountSignedIn, null);
});

test("poori list: Counter2 bina login Connected, Counter1 not connected, reinstall duplicate nahi (Dec 19)", () => {
  const now = Date.parse("2026-12-19T02:00:00Z");
  const registry = { counters: {
    "dev-old": { name: "Counter 1", hostname: "SHOP-PC1", address: "192.168.1.9", version: "1.1.101", lastSeenAt: "2026-12-19T01:00:00Z" },
    "dev-2": { name: "Counter 2", hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.102", lastSeenAt: "2026-12-19T01:59:57Z" },
  } };
  const seen = new Map([
    // Counter 2 computer connected hai, account login nahi.
    ["dev-2", { hostname: "SHOP-PC2", address: "192.168.1.10", version: "1.1.102", lastSeenAt: now - 3_000, account: { name: null, username: null, signedIn: false } }],
  ]);
  const systems = buildSystemsList({ registry, seen, access: parseAccessStore(null), now });
  assert.deepEqual(systems.map((s) => s.name), ["Counter 1", "Counter 2"]);
  assert.equal(systems[0].connected, false);
  assert.equal(systems[1].connected, true);
  assert.equal(systems[1].accountSignedIn, false);
  // Reinstall: nayi deviceId, wohi hostname -> wohi Counter 1 row
  // connected, extra Counter 3 row nahi banti.
  const seen2 = new Map([
    ["dev-new", { hostname: "shop-pc1", address: "192.168.1.44", version: "1.1.102", lastSeenAt: now - 2_000, account: { name: "Counter 1", username: "counter1", signedIn: true } }],
  ]);
  const systems2 = buildSystemsList({ registry, seen: seen2, access: parseAccessStore(null), now });
  assert.deepEqual(systems2.map((s) => s.name), ["Counter 1", "Counter 2"]);
  assert.equal(systems2[0].connected, true);
  assert.equal(systems2[0].accountUsername, "counter1");
});
