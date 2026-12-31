// LAN discovery for the offline POS (owner Dec 15, 2026: "IP khud
// detect"). The main (owner) computer answers a UDP broadcast on the
// shop network; counters find it by themselves — nobody types an IP
// address anywhere. Pure helpers here so they can be unit-tested
// without Electron; main.cjs owns the sockets.

const DISCOVERY_PORT = 3101;
const DISCOVER_MESSAGE = "CASHCARRY_MAIN_DISCOVER_V1";
const APP_ID = "cash-carry-offline-pos";

/** The main computer's license summary as counters may see it
 *  (owner Dec 31, 2026: license dukaan ki hoti hai, machine ki
 *  nahi). Only the evaluated state travels — never the key, the
 *  machine code or the shop record. Anything malformed → null,
 *  and a null summary makes the counter fall back to its neutral
 *  unlocked state, never to its own trial clock. */
function cleanLicenseSummary(license) {
  if (!license || typeof license !== "object") return null;
  const status = license.status;
  if (status !== "trial" && status !== "active" && status !== "expired" && status !== "clock") {
    return null;
  }
  const daysLeft = Number(license.daysLeft);
  if (!Number.isFinite(daysLeft) || daysLeft < 0) return null;
  return {
    status,
    plan: license.plan === "trial" || license.plan === "month" ? license.plan : null,
    daysLeft: Math.min(Math.floor(daysLeft), 99999),
    expiresAt:
      typeof license.expiresAt === "number" && Number.isFinite(license.expiresAt)
        ? license.expiresAt
        : null,
  };
}

function encodeMainReply({ host, port, ownerReady, counterName, version, updatePort, disconnected, license }) {
  return Buffer.from(JSON.stringify({
    app: APP_ID, role: "main", host, port, ownerReady: !!ownerReady && !disconnected,
    // Owner disconnected this counter from the main computer
    // (Dec 17): counter screen shows "Main server disconnected"
    // and the POS cannot be used until the owner connects it again.
    disconnected: !!disconnected,
    counterName: counterName || null,
    // LAN counter auto-update (owner Dec 16): counters compare the
    // main computer's version with their own and take the update
    // package from the main computer over the shop network.
    version: version || null,
    updatePort: Number(updatePort) > 0 ? Number(updatePort) : null,
    // Shop license state (owner Dec 31, 2026): counters inherit
    // the main computer's license — a licensed main means every
    // counter is licensed, with no trial bar of its own.
    license: cleanLicenseSummary(license),
  }));
}

// Counter -> main discovery request. Carries the counter computer's
// permanent device id + hostname so the main computer can give it
// its own clear folder name (Counter 1, Counter 2, ...) and keep
// its status/backup records separate from every other system.
// It also carries the account signed in on that counter (owner
// Dec 19): "connected" on the main computer only proved the
// counter PC was on the network, while its screen could be stuck
// signed out. account is { name, username, signedIn } or null when unknown
// (older counter app / not probed yet) — never a password or token.
function cleanAccount(account) {
  if (!account || typeof account !== "object") return null;
  if (typeof account.signedIn !== "boolean") return null;
  return {
    name: typeof account.name === "string" && account.name.trim()
      ? account.name.trim().slice(0, 80)
      : null,
    // Username ID likha aaye (owner Dec 19: Owner 3 (owner3)).
    username: typeof account.username === "string" && account.username.trim()
      ? account.username.trim().slice(0, 120)
      : null,
    signedIn: account.signedIn,
  };
}

function encodeDiscoverRequest({ deviceId, hostname, version, account } = {}) {
  return Buffer.from(JSON.stringify({
    app: APP_ID, role: "counter", message: DISCOVER_MESSAGE,
    deviceId: deviceId || null, hostname: hostname || null,
    version: version || null,
    account: cleanAccount(account),
  }));
}

function decodeDiscoverRequest(buf) {
  const text = String(buf).trim();
  if (text === DISCOVER_MESSAGE) {
    return { deviceId: null, hostname: null, version: null, account: null };
  }
  try {
    const msg = JSON.parse(text);
    if (msg.app !== APP_ID || msg.role !== "counter" || msg.message !== DISCOVER_MESSAGE) return null;
    return {
      deviceId: typeof msg.deviceId === "string" ? msg.deviceId.slice(0, 100) : null,
      hostname: typeof msg.hostname === "string" ? msg.hostname.slice(0, 100) : null,
      version: typeof msg.version === "string" ? msg.version.slice(0, 30) : null,
      account: cleanAccount(msg.account),
    };
  } catch {
    return null;
  }
}

function decodeMainReply(buf, fallbackHost) {
  try {
    const msg = JSON.parse(String(buf));
    if (msg.app !== APP_ID || msg.role !== "main") return null;
    // The packet's source address is the main computer's address on
    // THIS counter's network. The advertised host can be a virtual
    // adapter (Hyper-V/VMware/VPN) that the counter cannot reach —
    // owner Dec 16: counter stayed on "Main server is off" on the
    // same Wi-Fi. Always trust the sender address first.
    const host = fallbackHost || (typeof msg.host === "string" && msg.host ? msg.host : null);
    if (!host) return null;
    const port = Number(msg.port) > 0 ? Number(msg.port) : 3100;
    return {
      host, port, ownerReady: !!msg.ownerReady && !msg.disconnected,
      disconnected: !!msg.disconnected, counterName: msg.counterName || null,
      version: typeof msg.version === "string" ? msg.version.slice(0, 30) : null,
      updatePort: Number(msg.updatePort) > 0 ? Number(msg.updatePort) : null,
      license: cleanLicenseSummary(msg.license),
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

function isIpv4Iface(iface) {
  return !!iface && (iface.family === "IPv4" || iface.family === 4) && !iface.internal;
}

function broadcastTargets(interfaces) {
  const targets = new Set(["255.255.255.255"]);
  for (const list of Object.values(interfaces || {})) {
    for (const iface of list || []) {
      if (!isIpv4Iface(iface)) continue;
      const b = broadcastAddress(iface.address, iface.netmask);
      if (b) targets.add(b);
    }
  }
  return [...targets];
}

function ipv4Parts(address) {
  const parts = String(address || "").split(".").map(Number);
  return parts.length === 4 && parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

function isPrivateIpv4(address) {
  const p = ipv4Parts(address);
  if (!p) return false;
  return p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168);
}

function sameSubnet(address, netmask, other) {
  const a = ipv4Parts(address); const m = ipv4Parts(netmask); const o = ipv4Parts(other);
  if (!a || !m || !o) return false;
  return a.every((part, i) => (part & m[i]) === (o[i] & m[i]));
}

const VIRTUAL_ADAPTER = /virtual|vmware|hyper-v|vethernet|tailscale|zerotier|hamachi|docker|wsl|vpn|loopback/i;

// Address the main computer should advertise to a counter at
// `remoteAddress`: the interface on the counter's own subnet, never
// blindly the first adapter (often a virtual one on Windows).
function chooseReplyHost(interfaces, remoteAddress) {
  let best = null;
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const iface of list || []) {
      if (!isIpv4Iface(iface)) continue;
      let score = 0;
      if (sameSubnet(iface.address, iface.netmask, remoteAddress)) score += 100;
      if (isPrivateIpv4(iface.address)) score += 10;
      if (VIRTUAL_ADAPTER.test(name)) score -= 50;
      if (/wi-?fi|wlan|ethernet/i.test(name)) score += 5;
      if (!best || score > best.score) best = { address: iface.address, score };
    }
  }
  return best ? best.address : "";
}

// Direct (unicast) discovery targets. Broadcast alone is not
// enough (owner Dec 16: counter wire se connect phir bhi Main
// off): routers drop broadcast between wired/Wi-Fi clients, wired
// and Wi-Fi can sit on different subnets, and a cable without DHCP
// gets a 169.254 address. So ask, in order: every address in every
// local adapter's own /24 (wired, Wi-Fi, virtual last), then the
// neighbouring and common shop subnets. Nobody types an IP.
function unicastTargets(interfaces) {
  const own = [];
  const seen = new Set();
  const pushSubnet = (list, a, b, c, selfLast) => {
    for (let last = 1; last <= 254; last++) {
      if (last === selfLast) continue;
      const t = `${a}.${b}.${c}.${last}`;
      if (!seen.has(t)) { seen.add(t); list.push(t); }
    }
  };
  const adapters = [];
  for (const [name, list] of Object.entries(interfaces || {})) {
    for (const iface of list || []) {
      if (!isIpv4Iface(iface)) continue;
      const p = ipv4Parts(iface.address);
      if (!p || p[0] === 127) continue;
      adapters.push({ name, p, virtual: VIRTUAL_ADAPTER.test(name) });
    }
  }
  adapters.sort((x, y) => Number(x.virtual) - Number(y.virtual));
  for (const { p } of adapters) seen.add(p.join("."));
  for (const { p } of adapters) pushSubnet(own, p[0], p[1], p[2], p[3]);
  const extra = [];
  const prefixes = new Set();
  for (const { p } of adapters) {
    if (p[0] === 192 && p[1] === 168) {
      for (const d of [-2, -1, 1, 2]) {
        if (p[2] + d >= 0 && p[2] + d <= 255) prefixes.add(`192.168.${p[2] + d}`);
      }
    }
  }
  for (const prefix of ["192.168.0", "192.168.1", "192.168.2", "192.168.10",
    "192.168.100", "10.0.0", "10.0.1", "172.16.0", "172.16.1"]) {
    prefixes.add(prefix);
  }
  for (const prefix of prefixes) {
    const [a, b, c] = prefix.split(".").map(Number);
    pushSubnet(extra, a, b, c, -1);
  }
  return [...own, ...extra];
}

function localIpv4Addresses(interfaces) {
  const out = [];
  for (const list of Object.values(interfaces || {})) {
    for (const iface of list || []) {
      if (isIpv4Iface(iface) && !out.includes(iface.address)) out.push(iface.address);
    }
  }
  return out;
}

module.exports = {
  DISCOVERY_PORT,
  DISCOVER_MESSAGE,
  APP_ID,
  cleanLicenseSummary,
  encodeMainReply,
  decodeMainReply,
  encodeDiscoverRequest,
  decodeDiscoverRequest,
  cleanAccount,
  broadcastAddress,
  broadcastTargets,
  unicastTargets,
  chooseReplyHost,
  sameSubnet,
  isPrivateIpv4,
  localIpv4Addresses,
  isIpv4Iface,
};
