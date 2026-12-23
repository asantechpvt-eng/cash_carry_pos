// cursor-scheme.cjs pins (owner Dec 24, 2026): Windows busy
// cursor (IDC_APPSTARTING arrow+ring / IDC_WAIT) OS level par
// lagta hai, CSS suppression wahan pohanchti hi nahi — is liye
// scheme ke dono busy slots plain arrow par jana lazmi hai,
// sirf Windows par, opt-out par restore, aur reg arguments
// bilkul wahi jo module asal mein chalata hai.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ARROW_VALUE,
  BUSY_SLOTS,
  cursorSchemePlan,
  regAddArgs,
  regQueryArgs,
  parseRegValue,
} = require("./cursor-scheme.cjs");

test("windows par dono busy slots plain arrow par jate hain", () => {
  const plan = cursorSchemePlan({ platform: "win32", env: {} });
  assert.equal(plan.apply, true);
  assert.equal(plan.restore, false);
  assert.deepEqual(plan.entries.map((e) => e.name), ["AppStarting", "Wait"]);
  for (const e of plan.entries) assert.equal(e.value, ARROW_VALUE);
  assert.equal(ARROW_VALUE, "%SystemRoot%\\cursors\\aero_arrow.cur");
  assert.deepEqual(BUSY_SLOTS, ["AppStarting", "Wait"]);
});

test("CC_SHOW_BUSY_CURSOR=1 par apply nahi, restore hota hai", () => {
  const plan = cursorSchemePlan({ platform: "win32", env: { CC_SHOW_BUSY_CURSOR: "1" } });
  assert.equal(plan.apply, false);
  assert.equal(plan.restore, true);
  assert.deepEqual(plan.entries, []);
});

test("windows ke ilawa kuch nahi hota", () => {
  for (const platform of ["linux", "darwin"]) {
    const plan = cursorSchemePlan({ platform, env: {} });
    assert.equal(plan.apply, false);
    assert.equal(plan.restore, false);
  }
});

test("reg add arguments: HKCU cursors key, REG_EXPAND_SZ, force", () => {
  const args = regAddArgs({ name: "AppStarting", value: ARROW_VALUE });
  assert.deepEqual(args, [
    "add", "HKCU\\Control Panel\\Cursors", "/v", "AppStarting",
    "/t", "REG_EXPAND_SZ", "/d", "%SystemRoot%\\cursors\\aero_arrow.cur", "/f",
  ]);
  assert.deepEqual(regQueryArgs("Wait"), ["query", "HKCU\\Control Panel\\Cursors", "/v", "Wait"]);
});

test("reg query output se value parse hoti hai", () => {
  const out = [
    "",
    "HKEY_CURRENT_USER\\Control Panel\\Cursors",
    "    AppStarting    REG_EXPAND_SZ    %SystemRoot%\\cursors\\aero_working.ani",
    "    Wait    REG_EXPAND_SZ    %SystemRoot%\\cursors\\aero_busy.ani",
    "",
  ].join("\r\n");
  assert.equal(parseRegValue(out, "AppStarting"), "%SystemRoot%\\cursors\\aero_working.ani");
  assert.equal(parseRegValue(out, "Wait"), "%SystemRoot%\\cursors\\aero_busy.ani");
  assert.equal(parseRegValue(out, "Arrow"), null);
  assert.equal(parseRegValue("", "Wait"), null);
  assert.equal(parseRegValue(null, "Wait"), null);
});
