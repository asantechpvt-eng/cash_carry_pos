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
  SPI_SETCURSORS,
  cursorSchemePlan,
  regAddArgs,
  regQueryArgs,
  parseRegValue,
  cursorReloadScript,
  cursorReloadArgs,
  schemeApplied,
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

test("session reload: SPI_SETCURSORS PowerShell se bulaya jata hai (v1.1.155 ka gap)", () => {
  // Registry write akela chalte session mein asar nahi karta —
  // reload call ke baghair fix kagaz par hi rehta hai.
  assert.equal(SPI_SETCURSORS, 0x0057);
  const script = cursorReloadScript();
  assert.match(script, /SystemParametersInfo/);
  assert.match(script, /user32\.dll/);
  assert.ok(script.includes(String(SPI_SETCURSORS)), "script mein SPI_SETCURSORS code ho");
  assert.ok(script.includes(", 3)"), "SPIF_UPDATEINIFILE|SENDCHANGE flags hon");
  const args = cursorReloadArgs();
  assert.equal(args[0], "-NoProfile");
  assert.ok(args.includes("-Command"));
  assert.equal(args[args.length - 1], script);
});

test("schemeApplied: verify sirf tab true jab dono slots asal arrow par hon", () => {
  assert.equal(schemeApplied({ AppStarting: ARROW_VALUE, Wait: ARROW_VALUE }), true);
  assert.equal(schemeApplied({ AppStarting: "%systemroot%\\cursors\\AERO_ARROW.CUR", Wait: ARROW_VALUE }), true);
  assert.equal(schemeApplied({ AppStarting: "%SystemRoot%\\cursors\\aero_working.ani", Wait: ARROW_VALUE }), false);
  assert.equal(schemeApplied({ AppStarting: ARROW_VALUE, Wait: null }), false);
  assert.equal(schemeApplied({}), false);
  assert.equal(schemeApplied(null), false);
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
