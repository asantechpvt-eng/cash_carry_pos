// Owner Dec 23, 2026 — Product Add/Edit popup: Alternate Barcodes,
// Child Items (Nested Barcodes) and Quantity price tiers sit directly
// under Product flags in the same column (not as full-width bars at
// the bottom of the popup), and form sections stay closed by default
// ("by default sb close rhy") except the Dec 24 defaults: Identity
// open on Add, Pricing & stock open on Edit. Sections with a validation
// error still open themselves via FormSection's hasError effect.
// Run: node --test lib/retail-product-popup-order.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const catalog = read("../app/retail/products/ProductsCatalog.tsx");

test("only the owner-named sections open by default: Identity for Add, Pricing & stock for Edit", () => {
  // Owner Dec 24, 2026: Edit par Pricing & stock open, new product par
  // Identity open; baaki sab sections by default band hi rehte hain.
  assert.ok(catalog.includes("defaultOpen={!editing}"), "Identity opens by default only for a new product");
  assert.ok(catalog.includes("defaultOpen={Boolean(editing)}"), "Pricing & stock opens by default only on Edit");
  const passes = catalog.match(/defaultOpen=/g) ?? [];
  assert.equal(passes.length, 2, "no other section passes defaultOpen");
  assert.ok(!catalog.includes("defaultOpen wide"), "no FormSection usage passes defaultOpen inline with wide");
});

test("popup is wider and scrolls down only — no sideways scroll", () => {
  // Owner Dec 24, 2026: width thodi aur badi, scroll neeche ko lage
  // side ko nahi. The height-capped columns box spilled columns
  // sideways; the sections region must carry no cap/inner scroll.
  assert.ok(catalog.includes("max-w-[84rem]"), "popup card is wider than max-w-6xl");
  assert.ok(!catalog.includes("lg:max-h-[calc(100dvh-12rem)] lg:overflow-y-auto"), "sections region has no height cap or inner scroll");
  assert.ok(catalog.includes("overflow-y-auto overflow-x-hidden"), "overlay scrolls vertically and never sideways");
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
