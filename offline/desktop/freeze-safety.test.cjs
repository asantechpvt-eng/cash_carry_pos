// Freeze-safety pins (owner Dec 24, 2026: "achi tarah check
// karo is se screen to nahi atkegi kabhi — sync watcher aur
// cursor scheme se screen freeze ka koi chance na ho").
// Ye static pins main.cjs ke un hisso ko lock karte hain jin
// ki wajah se screen freeze NAMUMKIN hai:
//   1. asal sync hamesha ALAG child process mein chalta hai
//      (ELECTRON_RUN_AS_NODE spawn) — main/renderer kabhi
//      sync ka bojh nahi uthata, 15-min kill timer ke sath.
//   2. watcher ka pending-count check alag psql process se
//      aata hai, 5s kill timeout ke sath — DB atak jaye to
//      tick null par khatam, screen par koi asar nahi.
//   3. watcher timer unref'd hai; tick async (void) hai.
//   4. cursor guard ka interval unref'd hai, window band
//      honay par clear hota hai, aur us ka body sirf sasti
//      Electron calls par hai (koi sync IO nahi).
//   5. cursor scheme apply + watchdog (owner Dec 24 naya
//      hukm: restart-proof permanent hal): saari reg/
//      PowerShell calls async spawn hain, watchdog timer
//      unref'd hai aur sirf 2 halki queries/60s karta hai,
//      koi sync/blocking call nahi.
const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// Windows checkout par CRLF ho sakta hai — pehle normalize
// karo taake \n wale pins dono platforms par ek jaise chalein.
const mainSrc = readFileSync(join(__dirname, "main.cjs"), "utf8").replace(/\r\n/g, "\n");

test("sync hamesha alag child process mein, kill timer ke sath", () => {
  assert.match(mainSrc, /sync-worker\.mjs/);
  assert.match(mainSrc, /ELECTRON_RUN_AS_NODE: "1"/);
  assert.match(mainSrc, /timed out after 15 minutes/);
  assert.match(mainSrc, /if \(syncRunning\) \{ log\("\[sync\] already running/);
});

test("watcher pending-count: alag psql process + 5s kill timeout", () => {
  const fn = mainSrc.slice(mainSrc.indexOf("function readPendingOutboxCount"));
  const body = fn.slice(0, fn.indexOf("\n}\n") + 3);
  assert.match(body, /spawn\(psql/);
  assert.match(body, /5000/);
  assert.match(body, /child\.kill\(\)/);
  assert.ok(!/readFileSync|execSync|spawnSync/.test(body), "count check mein koi sync/blocking call nahi");
});

test("watcher tick async hai aur timer unref'd", () => {
  assert.match(mainSrc, /syncWatcherTimer = setInterval\(\(\) => \{ void syncWatcherTick\(\); \}, WATCH_POLL_MS\)/);
  assert.match(mainSrc, /syncWatcherTimer\.unref\(\)/);
});

test("cursor guard: interval unref'd, closed par clear, sync IO nahi", () => {
  const start = mainSrc.indexOf("const reassertCursor = () => {");
  assert.ok(start > 0, "reassertCursor mojood ho");
  const block = mainSrc.slice(start, mainSrc.indexOf("win.once(\"closed\"", start) + 120);
  assert.match(block, /setInterval\(reassertCursor, REASSERT_INTERVAL_MS\)/);
  assert.match(block, /cursorGuardTimer\.unref\(\)/);
  assert.match(block, /clearInterval\(cursorGuardTimer\)/);
  assert.ok(!/readFileSync|writeFileSync|execSync|spawnSync/.test(block), "guard body mein koi sync IO nahi");
});

test("cursor scheme: apply async spawn par, watchdog unref'd, sync IO nahi", () => {
  assert.match(mainSrc, /initBusyCursorScheme\(\)/);
  const start = mainSrc.indexOf("async function applyBusyCursorScheme");
  assert.ok(start > 0, "applyBusyCursorScheme mojood ho");
  const block = mainSrc.slice(start, mainSrc.indexOf("// Opt-out", start));
  assert.ok(!/execSync|spawnSync/.test(block), "apply path mein koi sync/blocking process call nahi — reg/reload sab async spawn helpers se");
  assert.match(mainSrc, /cursorWatchdogTimer\.unref\(\)/);
  assert.match(mainSrc, /WATCHDOG_INTERVAL_MS/);
});
