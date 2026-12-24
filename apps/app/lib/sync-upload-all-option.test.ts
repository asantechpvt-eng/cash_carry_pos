import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Full upload option — always offered, direction in the name
// (owner Dec 24, 2026, ~23:13-23:15 PKT): the owner reset the
// live shop to zero, connected the offline main computer, and
// found NO option to send data from offline to online. Two
// faults: (1) the "Upload First Time" button only rendered
// while the LOCAL first-sync stamp was pending
// (!fullImportCompletedAt || firstSyncPending). That stamp
// lives on this computer, per server origin — a live-side
// reset does not clear it, so after the reset the stamp still
// said "done" for the same address and the button vanished,
// even though the live server was empty. Sync Now only pushes
// changed rows, so no full offline -> online upload existed.
// (2) Even when visible, the name "Upload First Time" did not
// say which way the data goes, so the owner could not tell it
// was the offline -> online option. Fix: the full-upload
// action (mode "upload-first": re-queues every local sale,
// money entry, record and master row and pushes; nothing is
// imported) is ALWAYS in the actions list of BOTH popups, and
// every action name carries its direction: "Upload All to
// Live (Offline to Online)", "Import All from Live (Live to
// Offline)", "Full Everything (Both Ways)", "Sync Now (Both
// Ways)".
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);

test("full upload action is always in the sync actions list", () => {
  assert.match(shell, /\["upload-first", "Upload All to Live \(Offline to Online\)"/);
  // The upload entry must not be gated away when the first-sync
  // stamp is complete: no conditional that can yield an empty
  // upload entry.
  assert.doesNotMatch(
    shell,
    /firstSyncPending\)\s*\?\s*\[\["upload-first"[^]]*\]\s*as const\]\s*:\s*\[\]\)/,
  );
  // The direction-less old name is gone from the actions.
  assert.doesNotMatch(shell, /\["upload-first", "Upload First Time"/);
  assert.doesNotMatch(shell, /\["upload-first", "Upload All Data to Live"/);
});

test("every sync action name carries its direction, in both popups", () => {
  for (const label of [
    "Sync Now (Both Ways)",
    "Import All from Live (Live to Offline)",
    "Full Everything (Both Ways)",
    "Upload All to Live (Offline to Online)",
  ]) {
    assert.ok(
      shell.split(`"${label}"`).length - 1 >= 1,
      `label present: ${label}`,
    );
  }
  // Import and Full Everything appear in both the offline and
  // the live popup.
  assert.ok(shell.split('"Import All from Live (Live to Offline)"').length - 1 >= 2);
  assert.ok(shell.split('"Full Everything (Both Ways)"').length - 1 >= 2);
});

test("upload hint says data goes up and nothing is imported", () => {
  assert.match(
    shell,
    /Send all of this computer's data to the live server\. Nothing is imported\./,
  );
});
