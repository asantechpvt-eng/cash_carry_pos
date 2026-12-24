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
//   6. cold-start jad fix (owner Dec 24: jugar nahi, jad
//      se hal): boot/heal ke raste par tasklist/taskkill
//      kabhi spawnSync se nahi — pehchan aur kill async
//      helpers (process-run.cjs) se hote hain taake main
//      (UI) process freeze hi na ho; freeze hi Windows ko
//      busy circle dikhane par majboor karta tha. Aur
//      cursor scheme ka PowerShell/reg bojh bhi ab boot
//      ke baad peeche hota hai, cold start ki race mein
//      nahi — startup halka, window foran responsive.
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

test("cold-start jad fix: boot/heal raste par tasklist/taskkill spawnSync se kabhi nahi", () => {
  assert.ok(!/spawnSync\("tasklist"/.test(mainSrc), "tasklist pehchan hamesha async runCapture se — spawnSync main process freeze karta hai");
  const bootStart = mainSrc.indexOf("async function killRecordedApp");
  const bootEnd = mainSrc.indexOf("function portOpen", bootStart);
  assert.ok(bootStart > 0 && bootEnd > bootStart, "async kill helpers mojood hon");
  const block = mainSrc.slice(bootStart, bootEnd);
  assert.ok(!/spawnSync\(/.test(block), "killRecordedApp/killStaleLauncher mein koi spawnSync call nahi");
  assert.match(block, /await pidBelongsToPosAsync\(pid\)/);
  assert.match(block, /await killProcessTreeAsync/);
  assert.match(mainSrc, /await killStaleLauncher\(\{ preserveDatabase: dbPortOpen \}\)/, "bootInner stale launcher ko await karke hatata hai");
  assert.match(mainSrc, /await killStaleLauncher\(\{ preserveDatabase: !plan\.stopDatabase \}\)/, "heal bhi async rasta istemal karta hai");
});

test("cold-start jad fix: cursor scheme apply boot ke baad defer hota hai", () => {
  const schedStart = mainSrc.indexOf("function scheduleCursorSchemeAfterBoot");
  assert.ok(schedStart > 0, "scheduleCursorSchemeAfterBoot mojood ho");
  const schedBlock = mainSrc.slice(schedStart, mainSrc.indexOf("\n}\n", schedStart) + 3);
  assert.match(schedBlock, /setTimeout\(\(\) => \{ void initBusyCursorScheme\(\); \}, 5_000\)/);
  assert.match(schedBlock, /cursorSchemeDeferredStarted/);
  const bootStart = mainSrc.indexOf("async function boot() {");
  const bootBlock = mainSrc.slice(bootStart, mainSrc.indexOf("\n}\n", bootStart) + 3);
  assert.match(bootBlock, /scheduleCursorSchemeAfterBoot\(\)/, "har boot ke baad scheme schedule hota hai");
  const readyIdx = mainSrc.indexOf('app.whenReady().then(() => boot())');
  assert.ok(readyIdx > 0, "boot wala whenReady mojood ho");
  const beforeBoot = mainSrc.slice(Math.max(0, readyIdx - 600), readyIdx);
  assert.ok(!/void initBusyCursorScheme\(\)/.test(beforeBoot), "process start hotay hi scheme apply NAHI — PowerShell bojh cold start ki race se bahar hai");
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
