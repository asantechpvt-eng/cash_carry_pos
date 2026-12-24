import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Sync popup compact (owner Dec 24, 2026, WhatsApp): the popup
// fonts and fields were too big — on a laptop screen the Connect
// button fell below the screen. Both Sync popups (offline main +
// live) are now compact: small header, small fields, and a
// two-column layout on wide screens so the whole popup fits one
// laptop screen without scrolling.
const shell = readFileSync(
  new URL("../app/components/AppShell.tsx", import.meta.url),
  "utf8",
);
const categories = readFileSync(
  new URL("../app/components/SyncCategories.tsx", import.meta.url),
  "utf8",
);
const report = readFileSync(
  new URL("../app/components/SyncReport.tsx", import.meta.url),
  "utf8",
);

test("both sync popups use the two-column compact layout", () => {
  const grids = shell.match(/grid items-start gap-3 lg:grid-cols-2/g) ?? [];
  assert.equal(grids.length, 2, "offline + live popup both two-column");
});

test("popup headers and address field are compact", () => {
  assert.doesNotMatch(shell, /h-12 w-12/, "no big AK badge");
  assert.doesNotMatch(shell, /py-3\.5 text-lg font-extrabold/, "no oversized address input");
  assert.match(shell, /px-3 py-2 text-base font-extrabold/, "address input is compact");
  assert.match(shell, /Connect Main Computer/, "connect button still there");
});

test("offline status tiles became one compact strip", () => {
  assert.doesNotMatch(shell, /grid grid-cols-3 gap-2 text-center/, "old tall tiles gone");
  assert.match(shell, /Waiting to sync:/, "strip still shows the waiting count");
});

test("category switches and rows are compact", () => {
  assert.match(categories, /relative h-5 w-9/, "small switches");
  assert.doesNotMatch(categories, /relative h-6 w-11/, "old big switches gone");
  assert.match(categories, /px-3 py-1\.5/, "slim category rows");
});

test("movement report is compact and capped", () => {
  assert.match(report, /fullOpen \? 200 : 5/, "report is compact by default and opens in full from its button (owner Dec 24)");
  assert.doesNotMatch(report, /rounded-2xl px-4 py-3\.5/, "no tall connection card");
});
