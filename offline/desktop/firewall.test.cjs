const { test } = require("node:test");
const assert = require("node:assert/strict");
const { RULES, addRuleArgs, elevatedAddCommand } = require("./firewall.cjs");

test("main firewall allows discovery, POS and LAN update on local subnet only", () => {
  assert.deepEqual(RULES.map((r) => `${r.protocol}/${r.port}`), ["UDP/3101", "TCP/3100", "TCP/3102"]);
  for (const rule of RULES) {
    const args = addRuleArgs(rule);
    assert.ok(args.includes("dir=in"));
    assert.ok(args.includes("action=allow"));
    assert.ok(args.includes("remoteip=localsubnet"));
    assert.ok(args.includes("profile=any"));
  }
});

test("elevated command quotes rule names with spaces and ampersand", () => {
  const cmd = elevatedAddCommand(RULES);
  assert.match(cmd, /"name=Cash & Carry Offline POS \(Discovery\)"/);
  assert.equal(cmd.split("netsh ").length - 1, 3);
});
