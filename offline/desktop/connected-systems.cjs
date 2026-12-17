// Connected systems (owner Dec 17, 2026): main server ke sath kaun
// kaun se counter systems connect hain, alag column mein dikhao;
// wahan click se connect karo, band karna ho to disconnect bhi —
// counter screen par "Main server disconnected" aaye aur app use
// na ho jab tak main se dobara connect na karo.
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
        };
      }
    }
    return { blocked };
  } catch {
    return { blocked: {} };
  }
}

function isBlocked(store, key) {
  return !!(key && store?.blocked && store.blocked[String(key)]);
}

function setAccess(store, key, allowed, name, now = new Date()) {
  const next = parseAccessStore(store);
  const cleanKey = String(key || "").trim();
  if (!cleanKey) return next;
  if (allowed) {
    delete next.blocked[cleanKey];
  } else {
    next.blocked[cleanKey] = {
      at: now.toISOString(),
      name: typeof name === "string" && name ? name : null,
    };
  }
  return next;
}

// registry: Counters/registry.json shape {counters:{key:{name,
// hostname,address,version,lastSeenAt}}}; seen: Map/object key ->
// {hostname,address,version,lastSeenAt(ms)} from live discovery.
function buildSystemsList({ registry, seen, access, now = Date.now() } = {}) {
  const counters = registry?.counters || {};
  const seenMap = seen instanceof Map ? seen : new Map(Object.entries(seen || {}));
  const keys = new Set([...Object.keys(counters), ...seenMap.keys()]);
  const systems = [];
  for (const key of keys) {
    const entry = counters[key] || {};
    const live = seenMap.get(key) || {};
    const lastSeenMs = Number(live.lastSeenAt) ||
      (entry.lastSeenAt ? Date.parse(entry.lastSeenAt) : NaN);
    const blocked = isBlocked(access, key);
    systems.push({
      key,
      name: entry.name || access?.blocked?.[key]?.name || "Counter",
      hostname: live.hostname || entry.hostname || null,
      address: live.address || entry.address || null,
      version: live.version || entry.version || null,
      lastSeenAt: Number.isFinite(lastSeenMs) ? new Date(lastSeenMs).toISOString() : null,
      connected: !blocked && Number.isFinite(lastSeenMs) &&
        now - lastSeenMs <= CONNECTED_WINDOW_MS,
      blocked,
    });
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
};
