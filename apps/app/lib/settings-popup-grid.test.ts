import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Owner Dec 24, 2026: "setting page bht bkwas lg raha h ...
// ak screen ho jiski setting open krni us py click krny sy
// uska popup ajay." System Configuration ab ek saaf home
// grid hai: har setting ek tile, tile click par SIRF wahi
// setting popup mein khulti hai, baaki sab band rehti hain.
// Ye pin accordion wali purani shakal ki wapsi rokta hai.

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const settingsCard = read("../app/retail/settings/SettingsCard.tsx");
const settingsApp = read("../app/retail/settings/RetailSettingsApp.tsx");

test("a closed setting renders as a home tile, not an accordion band", () => {
  assert.match(settingsCard, /aria-haspopup="dialog"/);
  assert.match(settingsCard, /setOpenId\(id\)/);
  assert.doesNotMatch(settingsCard, /collapsible/);
  assert.doesNotMatch(settingsCard, /from "..\/..\/components\/ui"/);
});

test("the open setting is a modal popup and only one can be open", () => {
  assert.match(settingsCard, /role="dialog"/);
  assert.match(settingsCard, /aria-modal="true"/);
  // Open state is the single shared openId — two popups at
  // once are impossible by construction.
  assert.match(settingsCard, /const open = openId === id;/);
});

test("the popup closes by button, backdrop and Escape", () => {
  assert.match(settingsCard, />\s*Close\s*<\/button>/);
  assert.match(settingsCard, /aria-label="Close setting"/);
  assert.match(settingsCard, /e\.key === "Escape"/);
});

test("the settings home lays the tiles out in a responsive grid", () => {
  assert.match(
    settingsApp,
    /grid items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-3/,
  );
});

test("deep links still open exactly the named setting popup", () => {
  assert.match(settingsApp, /searchParams\.get\("section"\)/);
  assert.match(settingsApp, /setOpenSection\(section\)/);
  assert.match(settingsCard, /SettingsOpenContext/);
});
