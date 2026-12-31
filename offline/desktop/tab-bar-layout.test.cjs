// Collapsible tab bar (owner Dec 31, 2026): the bar must rest
// collapsed as a slim handle so the page header is never under
// a permanent strip, and expand to a real bar with the tab
// views moved below it. These tests pin the geometry, the two
// chrome pages, and the wiring (main.cjs, preload, packaging).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const {
  BAR_HEIGHT,
  HANDLE_WIDTH,
  HANDLE_HEIGHT,
  computeTabLayout,
  tabBarHtml,
  tabHandleHtml,
} = require("./tab-bar-layout.cjs");

function readText(path) {
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

test("collapsed: no bar, slim centred handle, views get the FULL window", () => {
  for (const [w, h] of [[1920, 1080], [1366, 768], [1024, 700], [800, 600]]) {
    const l = computeTabLayout({ width: w, height: h, expanded: false });
    assert.equal(l.bar, null, `${w}x${h}: collapsed must not show the full bar`);
    assert.deepEqual(l.area, { x: 0, y: 0, width: w, height: h },
      `${w}x${h}: collapsed area must be the whole window (header fully visible)`);
    assert.equal(l.handle.height, HANDLE_HEIGHT);
    assert.equal(l.handle.width, Math.min(HANDLE_WIDTH, w));
    assert.equal(l.handle.y, 0);
    // Centred: never over the left sidebar header, never over
    // the right window controls.
    assert.ok(l.handle.x > 0, "handle must not hug the left edge");
    assert.ok(l.handle.x + l.handle.width < w, "handle must not hug the right edge");
    assert.equal(l.handle.x, Math.floor((w - l.handle.width) / 2));
  }
});

test("expanded: full-width bar on top, views pushed fully below it", () => {
  for (const [w, h] of [[1920, 1080], [1366, 768], [1024, 700], [800, 600]]) {
    const l = computeTabLayout({ width: w, height: h, expanded: true });
    assert.equal(l.handle, null, `${w}x${h}: expanded must hide the handle`);
    assert.deepEqual(l.bar, { x: 0, y: 0, width: w, height: BAR_HEIGHT });
    assert.deepEqual(l.area, { x: 0, y: BAR_HEIGHT, width: w, height: h - BAR_HEIGHT },
      `${w}x${h}: a tab view must never sit under the expanded bar`);
  }
});

test("layout clamps degenerate sizes instead of going negative", () => {
  const tiny = computeTabLayout({ width: 120, height: 30, expanded: true });
  assert.ok(tiny.area.height >= 0);
  assert.ok(tiny.bar.height <= 30);
  const tinyC = computeTabLayout({ width: 120, height: 30, expanded: false });
  assert.ok(tinyC.handle.width <= 120);
  assert.ok(tinyC.handle.height <= 30);
  const empty = computeTabLayout({});
  assert.deepEqual(empty.area, { x: 0, y: 0, width: 0, height: 0 });
});

test("bar page: tabs, new-tab, hide button and pointer-leave auto-hide", () => {
  const html = decodeURIComponent(tabBarHtml().split(",").slice(1).join(","));
  assert.match(html, /id="newtab"/);
  assert.match(html, /id="hidebar"/);
  assert.match(html, /offlineTabs\.collapseTabs\(\)/);
  assert.match(html, /offlineTabs\.switchTab\(t\.id\)/);
  assert.match(html, /offlineTabs\.closeTab\(t\.id\)/);
  assert.match(html, /mouseleave/);
});

test("handle page: slim pill that expands on hover and on click", () => {
  const html = decodeURIComponent(tabHandleHtml().split(",").slice(1).join(","));
  assert.match(html, /id="pill"/);
  assert.match(html, /mouseenter/);
  assert.match(html, /addEventListener\("click"/);
  assert.match(html, /offlineTabs\.expandTabs\(\)/);
  assert.match(html, /onState/);
});

test("wiring: main.cjs drives the layout module and both chrome views", () => {
  const main = readText(join(__dirname, "main.cjs"));
  assert.match(main, /require\("\.\/tab-bar-layout\.cjs"\)/);
  assert.match(main, /computeTabLayout\(/);
  assert.match(main, /tabHandleHtml\(\)/);
  assert.match(main, /expanded: false/);
  assert.match(main, /ipcMain\.on\("tabs:expand"/);
  assert.match(main, /ipcMain\.on\("tabs:collapse"/);
  // The dead primary-view lookup (the 1.1.203 overlay jad) must
  // never come back: Electron 33 does not expose the window's
  // own view, so pretending to offset it is what buried the
  // header under the strip.
  assert.ok(!main.includes("primaryContentsView"),
    "primaryContentsView must stay deleted — it always returned null");
  assert.ok(!main.includes("TAB_BAR_HEIGHT"),
    "the permanent-strip constant must stay deleted");
});

test("wiring: preload exposes expand/collapse only through offlineTabs", () => {
  const preload = readText(join(__dirname, "preload.cjs"));
  assert.match(preload, /expandTabs: \(\) => ipcRenderer\.send\("tabs:expand"\)/);
  assert.match(preload, /collapseTabs: \(\) => ipcRenderer\.send\("tabs:collapse"\)/);
  assert.match(preload, /barEnter: \(\) => ipcRenderer\.send\("tabs:bar-enter"\)/);
});

test("packaging: tab-bar-layout.cjs ships in the desktop build files", () => {
  const pkg = JSON.parse(readText(join(__dirname, "package.json")));
  assert.ok(pkg.build.files.includes("tab-bar-layout.cjs"),
    "build.files must carry tab-bar-layout.cjs (the 1.1.203 main-ready lesson)");
  assert.equal(pkg.version, "1.1.204");
});
