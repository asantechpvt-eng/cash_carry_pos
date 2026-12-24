// Pin: the offline-sync register route must NEVER run DDL at
// runtime (owner Dec 24, 2026 — Connect Main Computer failed with
// only "Could not connect. Please check the internet and try
// again." even with the correct username and password).
//
// Root cause, reproduced as pos_app in psql: the route ran
//   ALTER TABLE offline_sync_devices ADD COLUMN IF NOT EXISTS ...
// inside the tenant transaction, guarded only by a JS .catch().
// The app connects as pos_app, which does not own the table, so
// Postgres failed the ALTER with "must be owner of table" — the
// catch swallowed the JS error but the transaction was already
// aborted, the next SELECT died with 25P02 ("current transaction
// is aborted"), the route returned a 500 HTML page, and the
// desktop app — which reads the server's JSON `error` field —
// fell back to its generic internet message. The owner's correct
// password passed auth every time; the crash was after auth, in
// the one-main-computer lock block. Server app log: 25P02 at
// 22:54:04 and 22:55:11 PKT, the exact seconds of his attempts.
//
// The device_key_sha256 column comes from migration 262 only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const routeSrc = readFileSync(
  join(here, "../app/api/offline-sync/register/route.ts"),
  "utf8",
);

test("register route runs no DDL at runtime", () => {
  assert.doesNotMatch(routeSrc, /ALTER\s+TABLE/i);
  assert.doesNotMatch(routeSrc, /ADD\s+COLUMN/i);
  assert.doesNotMatch(routeSrc, /CREATE\s+TABLE/i);
});

test("register route still reads the lock state for the tenant", () => {
  assert.match(routeSrc, /SELECT device_key_sha256 FROM offline_sync_devices/);
  assert.match(routeSrc, /decideSyncDeviceLock/);
});
