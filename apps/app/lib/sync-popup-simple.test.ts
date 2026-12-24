import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Sync popup simple + clear (owner Dec 24, 2026, photo of the new
// Live Sync popup): (1) the Live popup must SHOW the sync server
// address and say exactly where it is typed — the offline main
// computer's Sync popup, "Sync server address" field; (2) the
// offline popup's address field is the most prominent thing in
// its connect form (Step 1, big input, before the sign-in);
// (3) the Live popup shows WHICH offline system is connected —
// computer name, the address it connected to, connected status
// and last sync — in one clear card; (4) the old long confusing
// text blocks are gone from both popups.
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);

test("live popup shows the sync server address and where to type it", () => {
  assert.match(shell, /Sync server address/);
  assert.match(shell, /window\.location\.host/);
  assert.match(shell, /type this address/);
  assert.match(shell, /offline app, tap/);
});

test("live popup shows the connected main computer clearly", () => {
  assert.match(shell, /Main computer is connected/);
  assert.match(shell, /No main computer connected yet/);
  assert.match(shell, /Connected to/);
  assert.match(shell, /liveSync\.deviceName/);
  assert.match(shell, /Last sync/);
});

test("offline connect form leads with the address field", () => {
  assert.match(shell, /Step 1 · Sync server address/);
  assert.match(shell, /Step 2 · Sign in with the live owner account/);
  assert.match(shell, /Connect this main computer/);
  const step1 = shell.indexOf("Step 1 · Sync server address");
  const step2 = shell.indexOf("Step 2 · Sign in with the live owner account");
  assert.ok(step1 > 0 && step2 > step1, "address comes before the sign-in");
});

test("old long confusing text blocks are gone", () => {
  assert.doesNotMatch(shell, /it contacted this server just now/);
  assert.doesNotMatch(shell, /will show here after it syncs/);
  assert.doesNotMatch(shell, /The detailed data movement report \(what/);
  assert.doesNotMatch(shell, /Sync OFF applies on the offline main at its next sync\. After/);
  assert.doesNotMatch(shell, /This connection can only be made from the main/);
});
