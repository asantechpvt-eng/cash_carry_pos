import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Upload All Data to Live — always offered (owner Dec 24, 2026,
// ~23:13 PKT): the owner reset the live shop to zero, connected
// the offline main computer, and found NO option to send data
// from offline to online. Root cause: the "Upload First Time"
// button only rendered while the LOCAL first-sync stamp was
// pending (!fullImportCompletedAt || firstSyncPending). That
// stamp lives on this computer, per server origin — a live-side
// reset does not clear it, so after the reset the stamp still
// said "done" for the same address and the button vanished,
// even though the live server was empty. Sync Now only pushes
// changed rows, so no full offline -> online upload existed.
// The full-upload action (mode "upload-first": re-queues every
// local sale, money entry, record and master row and pushes;
// nothing is imported) must ALWAYS be in the actions list —
// labelled "Upload First Time" while this server has not had
// its first upload, and "Upload All Data to Live" afterwards.
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);

test("full upload action is always in the sync actions list", () => {
  assert.match(shell, /"Upload All Data to Live"/);
  assert.match(shell, /"Upload First Time"/);
  // Both labels run the same full-upload mode.
  assert.match(shell, /\["upload-first", "Upload All Data to Live"/);
  assert.match(shell, /\["upload-first", "Upload First Time"/);
  // The upload entry must not be gated away when the first-sync
  // stamp is complete: no conditional that can yield an empty
  // upload entry.
  assert.doesNotMatch(
    shell,
    /firstSyncPending\)\s*\?\s*\[\["upload-first"[^]]*\]\s*as const\]\s*:\s*\[\]\)/,
  );
});

test("upload hint says data goes up and nothing is imported", () => {
  assert.match(
    shell,
    /Send all of this computer's data to the live server\. Nothing is imported\./,
  );
});
