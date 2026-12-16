// Windows Firewall for the main (owner) computer.
//
// Counters reach the main computer over the shop network:
//   UDP 3101  discovery ("main computer kahan hai")
//   TCP 3100  the POS itself
//   TCP 3102  LAN counter auto-update package
// A per-user oneClick installer cannot add firewall rules (that
// needs admin), and Windows blocks these inbound ports by default —
// owner Dec 16: counter on the same Wi-Fi stayed on "Main server is
// off" while the owner account was logged in on the main computer.
// So the main computer checks once and, only if the rules are
// missing, asks Windows (one UAC Yes) to allow them on the local
// private shop ranges only (wired and Wi-Fi may be different
// subnets). Rules are port-based, so updates never re-ask.

const RULES = [
  { name: "Cash & Carry Offline POS (Discovery LAN)", protocol: "UDP", port: 3101 },
  { name: "Cash & Carry Offline POS (Counter LAN)", protocol: "TCP", port: 3100 },
  { name: "Cash & Carry Offline POS (Counter Update LAN)", protocol: "TCP", port: 3102 },
];

function showRuleArgs(rule) {
  return ["advfirewall", "firewall", "show", "rule", `name=${rule.name}`];
}

function addRuleArgs(rule) {
  return [
    "advfirewall", "firewall", "add", "rule",
    `name=${rule.name}`,
    "dir=in", "action=allow",
    `protocol=${rule.protocol}`, `localport=${rule.port}`,
    // Shop network only, whatever Windows calls the Wi-Fi profile
    // (Private or Public) — never the whole internet.
    "profile=any", "remoteip=192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,169.254.0.0/16",
  ];
}

// One elevated netsh run adds every missing rule. The commands are
// joined with & inside a single cmd so the owner sees ONE UAC
// prompt, not three.
function elevatedAddCommand(rules) {
  // Rule names contain spaces and "&" — quote every argument that
  // needs it or cmd would split the command at the ampersand.
  const quote = (a) => (/[\s&]/.test(a) ? `"${a}"` : a);
  return rules
    .map((r) => `netsh ${addRuleArgs(r).map(quote).join(" ")}`)
    .join(" & ");
}

module.exports = { RULES, showRuleArgs, addRuleArgs, elevatedAddCommand };
