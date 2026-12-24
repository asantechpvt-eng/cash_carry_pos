import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Owner Dec 24, 2026: "printer ki setting ek hi jagah ho —
// sidebar mein Printers hai to Settings se hata do." Printers
// ka complete card (printer select + slip design) do jagah
// mount tha: sidebar ki Printers page aur System Configuration
// ke andar ek section. Ab EK hi jagah hai: /retail/printers.
// Ye pin duplication ki wapsi rokta hai, aur ye bhi lock karta
// hai ke slip design usi ek jagah se save ho kar har print
// path par wahi saved design apply ho.

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const settingsApp = read("../app/retail/settings/RetailSettingsApp.tsx");
const printersPage = read("../app/retail/printers/PrintersPageApp.tsx");
const printersCard = read("../app/retail/settings/PrintersCard.tsx");
const innerEntries = read("./sidebar-inner-entries.ts");
const directPrint = read("./retail-direct-print.ts");
const receipt = read("../app/retail/components/RetailReceipt.tsx");

test("System Configuration no longer mounts the Printers card", () => {
  assert.doesNotMatch(settingsApp, /PrintersCard/);
  assert.doesNotMatch(settingsApp, /settings-printers/);
});

test("sidebar Find has no Printers deep link into System Configuration", () => {
  const sections = innerEntries.slice(
    innerEntries.indexOf("RETAIL_SETTINGS_SECTIONS"),
    innerEntries.indexOf("RETAIL_SETTINGS_SECTIONS") + 4000,
  );
  assert.doesNotMatch(sections, /id: "printers"/);
});

test("the standalone Printers page is the one place that mounts the card", () => {
  assert.match(printersPage, /<PrintersCard \/>/);
  assert.doesNotMatch(printersPage, /inSettings/);
  assert.doesNotMatch(printersCard, /inSettings/);
  assert.doesNotMatch(printersCard, /SettingsCard/);
});

test("slip design saved on the Printers page is what print paths apply", () => {
  // Save side: the card writes through the one shared store.
  assert.match(printersCard, /writeLocalPrinterSettings/);
  assert.match(printersCard, /withShopSlipDesign/);
  // Print side: direct print and the on-screen receipt both
  // resolve the design from that same shared store — no
  // second copy of the design anywhere.
  assert.match(directPrint, /resolvePrinterSettings/);
  assert.match(receipt, /slipDesignOf|resolvePrinterSettings/);
});
