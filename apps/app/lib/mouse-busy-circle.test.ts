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
