// Owner Dec 23, 2026 — Product Add/Edit popup: Alternate Barcodes,
// Child Items (Nested Barcodes) and Quantity price tiers sit directly
// under Product flags in the same column (not as full-width bars at
// the bottom of the popup), and EVERY form section stays closed by
// default ("by default sb close rhy"). Sections with a validation
// error still open themselves via FormSection's hasError effect.
// Run: node --test lib/retail-product-popup-order.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const catalog = read("../app/retail/products/ProductsCatalog.tsx");

test("no section opens by default anywhere in the product popup", () => {
  // FormSection still accepts the prop; no section may pass it any more.
  assert.ok(!/\n\s+defaultOpen\n/.test(catalog), "no FormSection usage passes defaultOpen on its own line");
  assert.ok(!catalog.includes("defaultOpen wide"), "no FormSection usage passes defaultOpen inline");
});

test("the three sections sit under Product flags, in order, without the wide column-span", () => {
  const flags = catalog.indexOf('title="Product flags"');
  const alt = catalog.indexOf("Alternate Barcodes${");
  const child = catalog.indexOf('title="Child Items (Nested Barcodes)"');
  const tiers = catalog.indexOf('title="Quantity price tiers"');
  assert.ok(flags > -1 && alt > flags, "Alternate Barcodes comes after Product flags");
  assert.ok(child > alt, "Child Items comes after Alternate Barcodes");
  assert.ok(tiers > child, "Quantity price tiers comes after Child Items");
  assert.ok(!catalog.includes('title="Quantity price tiers" wide'), "tiers section is not wide");
  assert.ok(!catalog.includes('title="Child Items (Nested Barcodes)" hasError={Boolean(fieldErrors.units)} wide'), "child section is not wide");
});
