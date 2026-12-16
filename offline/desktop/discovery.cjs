// LAN discovery for the offline POS (owner Dec 15, 2026: "IP khud
// detect"). The main (owner) computer answers a UDP broadcast on the
// shop network; counters find it by themselves — nobody types an IP
// address anywhere. Pure helpers here so they can be unit-tested
// without Electron; main.cjs owns the sockets.

const DISCOVERY_PORT = 3101;
const DISCOVER_MESSAGE = "CASHCARRY_MAIN_DISCOVER_V1";
const APP_ID = "cash-carry-offline-pos";

function encodeMainReply({ host, port, ownerReady, counterName, version, updatePort }) {
  return Buffer.from(JSON.stringify({
    app: APP_ID, role: "main", host, port, ownerReady: !!ownerReady,
    counterName: counterName || null,
    // LAN counter auto-update (owner Dec 16): counters compare the
    // main computer's version with their own and take the update
    // package from the main computer over the shop network.
    version: version || null,
    updatePort: Number(updatePort) > 0 ? Number(updatePort) : null,
  }));
}

// Counter -> main discovery request. Carries the counter computer's
// permanent device id + hostname so the main computer can give it
// its own clear folder name (Counter 1, Counter 2, ...) and keep
// its status/backup records separate from every other system.
function encodeDiscoverRequest({ deviceId, hostname, version } = {}) {
  return Buffer.from(JSON.stringify({
    app: APP_ID, role: "counter", message: DISCOVER_MESSAGE,
    deviceId: deviceId || null, hostname: hostname || null,
    version: version || null,
  }));
}

function decodeDiscoverRequest(buf) {
  const text = String(buf).trim();
  if (text === DISCOVER_MESSAGE) return { deviceId: null, hostname: null, version: null };
  try {
    const msg = JSON.parse(text);
    if (msg.app !== APP_ID || msg.role !== "counter" || msg.message !== DISCOVER_MESSAGE) return null;
    return {
      deviceId: typeof msg.deviceId === "string" ? msg.deviceId.slice(0, 100) : null,
      hostname: typeof msg.hostname === "string" ? msg.hostname.slice(0, 100) : null,
      version: typeof msg.version === "string" ? msg.version.slice(0, 30) : null,
    };
  } catch {
    return null;
  }
}

function decodeMainReply(buf, fallbackHost) {
  try {
    const msg = JSON.parse(String(buf));
    if (msg.app !== APP_ID || msg.role !== "main") return null;
    const host = typeof msg.host === "string" && msg.host ? msg.host : fallbackHost;
    if (!host) return null;
    const port = Number(msg.port) > 0 ? Number(msg.port) : 3100;
    return {
      host, port, ownerReady: !!msg.ownerReady, counterName: msg.counterName || null,
      version: typeof msg.version === "string" ? msg.version.slice(0, 30) : null,
      updatePort: Number(msg.updatePort) > 0 ? Number(msg.updatePort) : null,
    };
  } catch {
    return null;
  }
}

// Broadcast address for an IPv4 interface, e.g. 192.168.1.10/24 ->
// 192.168.1.255. Counters broadcast to every local subnet plus the
// global broadcast so discovery works on any shop router setup.
function broadcastAddress(address, netmask) {
  const a = String(address).split(".").map(Number);
  const m = String(netmask).split(".").map(Number);
  if (a.length !== 4 || m.length !== 4 || [...a, ...m].some((n) => !(n >= 0 && n <= 255))) {
    return null;
  }
  return a.map((part, i) => (part | (~m[i] & 255))).join(".");
}

function broadcastTargets(interfaces) {
  const targets = new Set(["255.255.255.255"]);
  for (const list of Object.values(interfaces || {})) {
    for (const iface of list || []) {
      if (iface.family !== "IPv4" || iface.internal) continue;
      const b = broadcastAddress(iface.address, iface.netmask);
      if (b) targets.add(b);
    }
  }
  return [...targets];
}

function localIpv4Addresses(interfaces) {
  const out = [];
  for (const list of Object.values(interfaces || {})) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal) out.push(iface.address);
    }
  }
  return out;
}

module.exports = {
  DISCOVERY_PORT,
  DISCOVER_MESSAGE,
  APP_ID,
  encodeMainReply,
  decodeMainReply,
  encodeDiscoverRequest,
  decodeDiscoverRequest,
  broadcastAddress,
  broadcastTargets,
  localIpv4Addresses,
};
