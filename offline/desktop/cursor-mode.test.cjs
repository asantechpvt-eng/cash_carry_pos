const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const test = require("node:test");
const { BUSY_CURSOR_CSS, busyCursorSuppressed } = require("./cursor-mode.cjs");

// Owner Dec 24, 2026: v1.1.153 mein bhi mouse ke sath loading
// circle — hukm: circle hide kar do, app level par busy cursor
// kabhi show hi na ho. Ye pins us setting ko lock karte hain.

test("suppression is on by default, opt-out only via CC_SHOW_BUSY_CURSOR=1", () => {
  assert.equal(busyCursorSuppressed({}), true);
  assert.equal(busyCursorSuppressed({ CC_SHOW_BUSY_CURSOR: "0" }), true);
  assert.equal(busyCursorSuppressed({ CC_SHOW_BUSY_CURSOR: "1" }), false);
});

test("css makes busy cursors impossible but keeps pointer and text", () => {
  assert.match(BUSY_CURSOR_CSS, /\*.*\{ cursor: default !important; \}/);
  assert.doesNotMatch(BUSY_CURSOR_CSS, /cursor: (wait|progress)/);
  assert.match(BUSY_CURSOR_CSS, /button.*\{ cursor: pointer !important; \}/);
  assert.match(BUSY_CURSOR_CSS, /input, textarea.*\{ cursor: text !important; \}/);
  assert.match(BUSY_CURSOR_CSS, /\.cursor-wait, \.cursor-progress \{ cursor: default !important; \}/);
});

test("shell injects the suppression css on every page load", () => {
  const main = readFileSync(join(__dirname, "main.cjs"), "utf8");
  assert.match(main, /require\("\.\/cursor-mode\.cjs"\)/);
  assert.match(main, /busyCursorSuppressed\(\)/);
  assert.match(main, /insertCSS\(BUSY_CURSOR_CSS\)/);
  assert.match(main, /"dom-ready", applyBusyCursorSuppression\)/);
  assert.match(main, /"did-finish-load", applyBusyCursorSuppression\)/);
});

test("suppression helper is packaged with the installer", () => {
  const pkg = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf8"));
  assert.ok(pkg.build.files.includes("cursor-mode.cjs"));
});
