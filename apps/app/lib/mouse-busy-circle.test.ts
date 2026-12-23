import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Owner Dec 23, 2026: v1.1.137 mein bhi mouse ke saath loading
// circle ghoom raha tha. Wajah background polling thi: update
// status har second naya object set karke poora shell re-render
// karta tha, paint probe har 15s poora DOM scan karta tha, owner
// check har 5s /api/me, counter discovery+probe har 3s. Ye pin
// test un sab ko halka rakhta hai.
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);
const dashboard = readFileSync(
  new URL("../app/retail/dashboard/DashboardApp.tsx", import.meta.url),
  "utf8",
);
const main = readFileSync(
  new URL("../../../offline/desktop/main.cjs", import.meta.url),
  "utf8",
);

test("update status poll is adaptive and change-only", () => {
  assert.doesNotMatch(shell, /setInterval\(\(\) => void poll\(\), 1000\)/);
  assert.match(shell, /active \? 1000 : 30_000/);
  assert.match(shell, /cur\.status === next!\.status/);
});

test("sync status polls do not re-render on unchanged data", () => {
  assert.match(shell, /JSON\.stringify\(cur\) === JSON\.stringify\(next\) \? cur : next/);
  assert.match(dashboard, /setInterval\(read, 20000\)/);
  assert.match(dashboard, /refreshConnectedSystems\(\); \}, 20000\)/);
});

test("electron background probes stay light", () => {
  assert.doesNotMatch(main, /querySelectorAll\('\*'\)/);
  assert.match(main, /\}, 60_000\);\n  if \(paintTimer\.unref\)/);
  assert.match(main, /refreshOwnerReady\(\); \}, 30_000\)/);
  assert.match(main, /lastConnectedCheckAt < 15_000/);
});

// Owner Dec 23, 2026 (v1.1.138 par bhi): polling halka karne ke
// baad bhi circle ghoom raha tha. Asal wajah baaqi thi: realtime
// socket har live screen par EK AISE host se connect karne ki
// koshish karta tha jo hai hi nahi — realtimeUrl() pehla label
// REPLACE karke "realtime.asanaipos.com" banata tha, jabke asal
// host sibling hai "cashcarry-realtime.asanaipos.com" (wahi
// handshake bhi deta hai, verified). Dead host par socket.io
// hamesha ke liye retry karta tha (polling + websocket), page
// ki network kabhi idle nahi hoti thi, OS busy cursor ghoomta
// rehta tha. Ab mapping sibling hai aur retries bounded hain.
const realtime = readFileSync(
  new URL("./useRealtime.ts", import.meta.url),
  "utf8",
);

test("realtime host is the sibling -realtime host, never a replaced label", async () => {
  const { realtimeHostFor } = await import("./useRealtime.ts");
  assert.equal(
    realtimeHostFor("cashcarry.asanaipos.com"),
    "cashcarry-realtime.asanaipos.com",
  );
  assert.equal(
    realtimeHostFor("demo-retail.asanaipos.com"),
    "demo-retail-realtime.asanaipos.com",
  );
  assert.equal(
    realtimeHostFor("kkr.asanaipos.com"),
    "kkr-realtime.asanaipos.com",
  );
  assert.doesNotMatch(realtime, /parts\[0\] = "realtime"/);
});

test("realtime reconnect is bounded so a dead host cannot spin forever", () => {
  assert.match(realtime, /reconnectionAttempts: 12/);
  assert.match(realtime, /timeout: 10_000/);
});

// Owner Dec 23, 2026 (permanent hal, v1.1.152 par bhi circle):
// exhaustive audit mein do aur unguarded poll bache thay —
// (1) AppShell sync poll ki FALLBACK branch (offlineApp hai,
// syncStatus bridge nahi) har 15 s (popup khula ho to 2 s) ek
// NAYA object literal set karti thi, yani poora shell har poll
// par guaranteed re-render; bridge branch mein JSON guard tha,
// fallback mein nahi tha. (2) NotificationCenter ka 30 s poll
// raw fetch tha — na timeout, na overlap guard, aur setRows /
// setPrefs har dafa unconditional. Dono ab change-only +
// bounded hain; ye pin dobara khulne nahi dega.
const bell = readFileSync(
  new URL("../app/components/NotificationCenter.tsx", import.meta.url),
  "utf8",
);

test("sync fallback branch is change-only, not a fresh object every poll", () => {
  assert.match(shell, /cur\.configured === false && cur\.lastSyncAt === null && cur\.pending === null && cur\.role === "main"/);
  assert.doesNotMatch(
    shell,
    /setSyncInfo\(\{ autoSync: true, intervalMinutes: 5, running: false, configured: false, lastSyncAt: null, pending: null, role: "main" \}\);/,
  );
});

// Owner Dec 24, 2026 (v1.1.153 mein bhi circle): hukm — circle
// hide kar do, app level par busy cursor kabhi show hi na ho.
// App code mein cursor: wait/progress pehle bhi kahin nahi tha;
// circle Chromium renderer ke busy lamhon mein apni taraf se
// set karta tha. Ab globals.css ka suppression block kisi bhi
// element ko busy cursor compute hi nahi karne deta (sab
// default, clickable par pointer, text fields mein text), aur
// desktop shell har load par wahi CSS inject karta hai
// (cursor-mode.cjs). Ye pin dono rastay lock karta hai.
const globalsCss = readFileSync(
  new URL("../app/globals.css", import.meta.url),
  "utf8",
);

test("busy cursor is suppressed app-wide in globals.css", () => {
  assert.match(globalsCss, /\*, \*::before, \*::after \{ cursor: default !important; \}/);
  assert.match(globalsCss, /\.cursor-wait, \.cursor-progress \{ cursor: default !important; \}/);
  assert.doesNotMatch(globalsCss, /cursor: (wait|progress)/);
});

test("desktop shell injects the same busy-cursor suppression", () => {
  assert.match(main, /require\("\.\/cursor-mode\.cjs"\)/);
  assert.match(main, /insertCSS\(BUSY_CURSOR_CSS\)/);
});

test("notification poll is bounded, single-flight and change-only", () => {
  assert.match(bell, /loadInFlightRef/);
  assert.match(bell, /ctl\.abort\(\), 10_000\)/);
  assert.match(bell, /JSON\.stringify\(cur\) === JSON\.stringify\(data\.notifications\)/);
  assert.doesNotMatch(bell, /await fetch\("\/api\/notifications\?limit=30"\)/);
});
