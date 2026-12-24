// cursor-scheme.cjs pins (owner Dec 24, 2026, naya hukm):
// manual Windows setting restart par reset ho jati hai, is
// liye app har start par busy slots (AppStarting/Wait) khud
// plain arrow par set karti hai + SPI_SETCURSORS reload +
// watchdog — restart ke baad bhi barkarar. Opt-out par asal
// values restore.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ARROW_VALUE,
  BUSY_SLOTS,
  SPI_SETCURSORS,
  WATCHDOG_INTERVAL_MS,
  cursorSchemePlan,
  regAddArgs,
  regQueryArgs,
  parseRegValue,
  cursorReloadScript,
  cursorReloadArgs,
  schemeApplied,
  schemeNeedsApply,
} = require("./cursor-scheme.cjs");

test("har start par apply: dono busy slots plain arrow par + watchdog ON", () => {
  for (const backupExists of [true, false]) {
    const plan = cursorSchemePlan({ platform: "win32", backupExists });
    assert.equal(plan.apply, true);
    assert.equal(plan.restore, false);
    assert.equal(plan.watchdog, true);
    assert.deepEqual(plan.entries, [
      { name: "AppStarting", value: ARROW_VALUE },
      { name: "Wait", value: ARROW_VALUE },
    ]);
  }
  assert.equal(ARROW_VALUE, "%SystemRoot%\\cursors\\aero_arrow.cur");
  assert.deepEqual(BUSY_SLOTS, ["AppStarting", "Wait"]);
  assert.equal(WATCHDOG_INTERVAL_MS, 60_000);
});

test("opt-out: backup ho to asal values restore, apply/watchdog band", () => {
  const plan = cursorSchemePlan({ platform: "win32", optOut: true, backupExists: true });
  assert.equal(plan.apply, false);
  assert.equal(plan.restore, true);
  assert.equal(plan.watchdog, false);
  const none = cursorSchemePlan({ platform: "win32", optOut: true, backupExists: false });
  assert.equal(none.apply, false);
  assert.equal(none.restore, false);
  assert.equal(none.watchdog, false);
});

test("windows ke ilawa kuch nahi hota", () => {
  for (const platform of ["linux", "darwin"]) {
    const plan = cursorSchemePlan({ platform, backupExists: true });
    assert.equal(plan.apply, false);
    assert.equal(plan.restore, false);
    assert.equal(plan.watchdog, false);
  }
});

test("schemeNeedsApply: reset ya verify-na-ho to dobara apply lazmi", () => {
  assert.equal(schemeNeedsApply({ AppStarting: ARROW_VALUE, Wait: ARROW_VALUE }), false);
  assert.equal(schemeNeedsApply({ AppStarting: "%SystemRoot%\\cursors\\aero_working.ani", Wait: ARROW_VALUE }), true);
  assert.equal(schemeNeedsApply({ AppStarting: ARROW_VALUE, Wait: null }), true);
  assert.equal(schemeNeedsApply({}), true);
  assert.equal(schemeNeedsApply(null), true);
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
