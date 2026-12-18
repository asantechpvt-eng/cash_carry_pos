// Connected systems (owner Dec 17, 2026): the main computer lists
// every counter system connected to it; the owner can connect or
// disconnect a counter there. A disconnected counter shows
// "Main server disconnected" and cannot use the POS until the
// owner connects it again.
//
// Pure helpers here (unit-tested); main.cjs owns sockets/files.
// A counter is "connected" when its discovery check was seen very
// recently (counters check every few seconds). "Blocked" is the
// owner's explicit disconnect, saved on the main computer so it
// survives restarts of both computers.

const CONNECTED_WINDOW_MS = 20_000;

function parseAccessStore(raw) {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const blocked = {};
    for (const [key, value] of Object.entries(parsed?.blocked || {})) {
      if (typeof key === "string" && key) {
        blocked[key] = {
          at: typeof value?.at === "string" ? value.at : null,
          name: typeof value?.name === "string" ? value.name : null,
          // Last LAN addresses this counter was seen from. The
          // server-side gate (counter-gate.cjs) blocks by address,
          // so the address must persist with the disconnect and
          // follow the counter if the router gives it a new IP.
          addresses: Array.isArray(value?.addresses)
            ? [...new Set(value.addresses.map(normalizeAddress).filter(Boolean))].slice(-3)
            : [],
        };
      }
    }
    return { blocked };
  } catch {
    return { blocked: {} };
  }
}

function normalizeAddress(address) {
  if (typeof address !== "string") return null;
  let a = address.trim().toLowerCase();
  if (a.startsWith("::ffff:")) a = a.slice(7);
  if (a === "::1") a = "127.0.0.1";
  return a || null;
}

function isLoopbackAddress(address) {
  const a = normalizeAddress(address);
  return a === "127.0.0.1" || a === "localhost";
}

function isBlocked(store, key) {
  return !!(key && store?.blocked && store.blocked[String(key)]);
}

function setAccess(store, key, allowed, name, now = new Date(), address = null) {
  const next = parseAccessStore(store);
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return next;
  if (allowed) {
    delete next.blocked[cleanKey];
    // Connecting this computer also clears its address from any
    // older disconnect entry (reinstall = new device id, same
    // computer): the gate blocks by address, so Connect must
    // unblock the address or the counter stays refused.
    const seen = normalizeAddress(address);
    if (seen) {
      for (const entry of Object.values(next.blocked)) {
        entry.addresses = (entry.addresses || []).filter((a) => a !== seen);
      }
    }
  } else {
    const prior = next.blocked[cleanKey]?.addresses || [];
    const seen = normalizeAddress(address);
    next.blocked[cleanKey] = {
      at: now.toISOString(),
      name: typeof name === "string" && name ? name : null,
      addresses: [...new Set([...prior, ...(seen ? [seen] : [])])].slice(-3),
    };
  }
  return next;
}

// Record where a blocked counter is now (discovery heartbeat), so
// the gate keeps blocking it after a router IP change or a restart
// of either computer. Returns the same store object when nothing
// changed, so callers can skip the file write.
function recordBlockedAddress(store, key, address) {
  const cleanKey = String(key || "").trim();
  const seen = normalizeAddress(address);
  if (!cleanKey || !seen || !isBlocked(store, cleanKey)) return store;
  const entry = store.blocked[cleanKey];
  if ((entry.addresses || []).includes(seen)) return store;
  const next = parseAccessStore(store);
  next.blocked[cleanKey].addresses = [
    ...new Set([...(next.blocked[cleanKey].addresses || []), seen]),
  ].slice(-3);
  return next;
}

// Every LAN address the gate must refuse: the addresses saved with
// each disconnect plus the registry address of each blocked
// counter (covers disconnects saved before addresses were stored).
function blockedAddresses(store, registry) {
  const out = new Set();
  for (const [key, entry] of Object.entries(store?.blocked || {})) {
    for (const a of entry?.addresses || []) {
      const n = normalizeAddress(a);
      if (n && !isLoopbackAddress(n)) out.add(n);
    }
    const reg = registry?.counters?.[key]?.address;
    const n = normalizeAddress(reg);
    if (n && !isLoopbackAddress(n)) out.add(n);
  }
  return out;
}

function isAddressBlocked(store, registry, address) {
  const n = normalizeAddress(address);
  if (!n || isLoopbackAddress(n)) return false;
  return blockedAddresses(store, registry).has(n);
}

// registry: Counters/registry.json shape {counters:{key:{name,
// hostname,address,version,lastSeenAt}}}; seen: Map/object key ->
// {hostname,address,version,lastSeenAt(ms)} from live discovery.
function buildSystemsList({ registry, seen, access, now = Date.now() } = {}) {
  const counters = registry?.counters || {};
  const rawSeen = seen instanceof Map ? seen : new Map(Object.entries(seen || {}));
  // Reinstall / deviceId badal jaye to wohi computer nayi key se
  // aata hai: purani Counter 1 row "Not connected" aur nayi
  // Counter 2 row alag dikhti thi (owner Dec 19). Hostname ya
  // address registry wali row se mile to live sighting usi row
  // par lagao — poori list ek computer = ek row, bina login bhi
  // Connected (account state alag column hai).
  const seenMap = new Map();
  for (const [key, live] of rawSeen) {
    let targetKey = key;
    if (!counters[key]) {
      const host = typeof live?.hostname === "string" ? live.hostname.trim().toLowerCase() : "";
      const addr = normalizeAddress(live?.address);
      const match = Object.entries(counters).find(([, entry]) =>
        (host && typeof entry.hostname === "string" && entry.hostname.trim().toLowerCase() === host) ||
        (addr && normalizeAddress(entry.address) === addr));
      if (match) targetKey = match[0];
    }
    const prev = seenMap.get(targetKey);
    if (!prev || Number(live?.lastSeenAt) >= Number(prev?.lastSeenAt)) {
      seenMap.set(targetKey, live);
    }
  }
  const keys = new Set([...Object.keys(counters), ...seenMap.keys()]);
  const systems = [];
  for (const key of keys) {
    const entry = counters[key] || {};
    const live = seenMap.get(key) || {};
    const lastSeenMs = Number(live.lastSeenAt) ||
      (entry.lastSeenAt ? Date.parse(entry.lastSeenAt) : NaN);
    const address = live.address || entry.address || null;
    const blocked = isBlocked(access, key) ||
      isAddressBlocked(access, registry, address);
    systems.push({
      key,
      name: entry.name || access?.blocked?.[key]?.name || "Counter",
      hostname: live.hostname || entry.hostname || null,
      address,
      version: live.version || entry.version || null,
      lastSeenAt: Number.isFinite(lastSeenMs) ? new Date(lastSeenMs).toISOString() : null,
      connected: !blocked && Number.isFinite(lastSeenMs) &&
        now - lastSeenMs <= CONNECTED_WINDOW_MS,
      blocked,
      // Account signed in on that counter (owner Dec 19), from
      // its discovery heartbeat. null = unknown (older counter
      // app, or not seen live yet). "Connected" above is only
      // the computer on the network — this is the login state,
      // shown separately so a signed-out counter screen is
      // visible from the main computer at a glance.
      accountName: typeof live.account?.name === "string" ? live.account.name : null,
      accountUsername: typeof live.account?.username === "string" ? live.account.username : null,
      accountSignedIn: typeof live.account?.signedIn === "boolean"
        ? live.account.signedIn
        : null,
    });
  }
  // Duplicate counter identity guard (owner Dec 18): two
  // different computers must never silently carry the same
  // counter name — the owner would not know which Counter 3 a
  // screen, folder or disconnect means. Normal assignment
  // (assignCounter) never repeats a name; a repeat here means a
  // cloned/copied system identity, so flag every copy plainly.
  const nameCounts = new Map();
  for (const system of systems) {
    const name = system.name.trim().toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
  }
  for (const system of systems) {
    system.duplicateName =
      (nameCounts.get(system.name.trim().toLowerCase()) || 0) > 1;
  }
  systems.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return systems;
}

module.exports = {
  CONNECTED_WINDOW_MS,
  parseAccessStore,
  isBlocked,
  setAccess,
  buildSystemsList,
  normalizeAddress,
  isLoopbackAddress,
  recordBlockedAddress,
  blockedAddresses,
  isAddressBlocked,
};
