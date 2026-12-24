// cursor-scheme.cjs pins (owner Dec 24, 2026, long-term
// hukm): app AB system ki cursor scheme KABHI apply nahi
// karti — circle app ke andar cursor-guard.cjs se handle hota
// hai. Is module ka ek hi kaam bacha hai: purani build ke
// backup se asal values EK dafa restore (legacy cleanup),
// aur us restore ke liye session reload.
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

test("app scheme KABHI apply nahi karti — backup ho ya na ho", () => {
  for (const backupExists of [true, false]) {
    const plan = cursorSchemePlan({ platform: "win32", backupExists });
    assert.equal(plan.apply, false);
    assert.deepEqual(plan.entries, []);
  }
  assert.equal(ARROW_VALUE, "%SystemRoot%\\cursors\\aero_arrow.cur");
  assert.deepEqual(BUSY_SLOTS, ["AppStarting", "Wait"]);
});

test("restore sirf tab jab purani build ka backup mojood ho (legacy cleanup)", () => {
  const plan = cursorSchemePlan({ platform: "win32", backupExists: true });
  assert.equal(plan.restore, true);
  assert.equal(plan.reason, "legacy-restore-once");
  const none = cursorSchemePlan({ platform: "win32", backupExists: false });
  assert.equal(none.restore, false);
  assert.equal(none.reason, "in-app-guard");
});

test("windows ke ilawa kuch nahi hota", () => {
  for (const platform of ["linux", "darwin"]) {
    const plan = cursorSchemePlan({ platform, backupExists: true });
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
