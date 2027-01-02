import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  entryCodeFor,
  findExactEntryProduct,
  findExactEntryUnit,
  findNameEntryProducts,
} from "./retail-classic-entry.ts";

const PRODUCTS = [
  { barcode: "8964000010110", sku: "CHEENI-KHULI", name: "Cheeni Khuli", units: [] },
  { barcode: null, sku: "SUGAR-1KG", name: "Sugar 1kg", units: [{ barcode: "111222333" }], altBarcodes: ["ALT-SUGAR-1"] },
  { barcode: "555", sku: "TEA-900", name: "Tapal Tea 900g", units: [] },
  { barcode: null, sku: "RICE-5KG", name: "Basmati Rice 5kg Bag", units: [] },
];

test("exact match: product barcode wins", () => {
  assert.equal(findExactEntryProduct(PRODUCTS, "8964000010110")?.name, "Cheeni Khuli");
});

test("exact match: pack-unit barcode resolves the product", () => {
  assert.equal(findExactEntryProduct(PRODUCTS, "111222333")?.name, "Sugar 1kg");
});

test("exact match: SKU as the Item ID", () => {
  assert.equal(findExactEntryProduct(PRODUCTS, "SUGAR-1KG")?.name, "Sugar 1kg");
  assert.equal(findExactEntryProduct(PRODUCTS, "CHEENI-KHULI")?.name, "Cheeni Khuli");
});

test("exact match: unknown code is null (never a guess)", () => {
  assert.equal(findExactEntryProduct(PRODUCTS, "000"), null);
  assert.equal(findExactEntryProduct(PRODUCTS, "  "), null);
});

test("exact match: alternate barcode resolves the product (after pack-unit, before SKU)", () => {
  assert.equal(findExactEntryProduct(PRODUCTS, "ALT-SUGAR-1")?.name, "Sugar 1kg");
});

test("name lookup: an alternate barcode matches (drive-found, C3 — the Classic dropdown ignored alternates)", () => {
  assert.deepEqual(
    findNameEntryProducts(PRODUCTS, "ALT").map((p) => p.name),
    ["Sugar 1kg"],
  );
  assert.deepEqual(
    findNameEntryProducts(PRODUCTS, "alt-sugar").map((p) => p.name),
    ["Sugar 1kg"],
  );
});

test("name lookup: ≥2 chars, case-insensitive, name/SKU/barcode", () => {
  assert.deepEqual(
    findNameEntryProducts(PRODUCTS, "sug").map((p) => p.name),
    ["Sugar 1kg"],
  );
  assert.deepEqual(
    findNameEntryProducts(PRODUCTS, "CHEENI").map((p) => p.name),
    ["Cheeni Khuli"],
  );
  assert.deepEqual(
    findNameEntryProducts(PRODUCTS, "tea-900").map((p) => p.name),
    ["Tapal Tea 900g"],
  );
});

test("112 lookup: exact barcode alone, prefix/middle hidden (owner 100000)", () => {
  const rows = [
    { barcode: "112", sku: "112", name: "Exact", units: [] },
    { barcode: "112278", sku: "112278", name: "Prefix", units: [] },
    { barcode: "073911205017", sku: "111278", name: "Middle", units: [] },
    { barcode: "999", sku: "ABC", name: "Name 112", units: [] },
  ];
  assert.deepEqual(
    findNameEntryProducts(rows, "112").map((p) => p.name),
    ["Exact"],
  );
});

test("name lookup: one char or no match returns nothing", () => {
  assert.deepEqual(findNameEntryProducts(PRODUCTS, "s"), []);
  assert.deepEqual(findNameEntryProducts(PRODUCTS, "zzz"), []);
});

test("entry code: barcode first, else SKU", () => {
  assert.equal(entryCodeFor(PRODUCTS[0]), "8964000010110");
  assert.equal(entryCodeFor(PRODUCTS[1]), "SUGAR-1KG");
});

test("pack unit: a pack barcode resolves its unit, base/SKU match none", () => {
  // The typed code must reach addByCode unchanged for pack barcodes
  // — entryCodeFor would hand it the product's base barcode and
  // add one base unit instead of the pack (Classic audit, Nov 14).
  assert.equal(findExactEntryUnit(PRODUCTS, "111222333")?.barcode, "111222333");
  assert.equal(findExactEntryUnit(PRODUCTS, "8964000010110"), null);
  assert.equal(findExactEntryUnit(PRODUCTS, "SUGAR-1KG"), null);
  assert.equal(findExactEntryUnit(PRODUCTS, "000"), null);
  assert.equal(findExactEntryUnit(PRODUCTS, "  "), null);
});

test("classic void: a successful in-place void refreshes the catalog", () => {
  // Source-level pin (Nov 14): submitVoid must refresh the loaded
  // catalog after the void succeeds — the void returns stock
  // server-side, but the rail's On Hand Qty reads the counter's
  // in-memory snapshot and kept showing the stale post-sale value
  // until the page was reloaded. Same reload afterSale does after
  // every sale; the void path simply never called it.
  const view = readFileSync(
    new URL(
      "../app/retail/counter/ClassicCounterView.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(
    view.includes("onRefreshProducts: () => void;"),
    "Classic view must accept a catalog refresh callback",
  );
  assert.ok(
    view.includes("onRefreshProducts();"),
    "submitVoid must call the catalog refresh after a successful void",
  );
  const app = readFileSync(
    new URL("../app/retail/counter/CounterApp.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(
    app.includes("onRefreshProducts={refreshCatalog}"),
    "CounterApp must wire the catalog refresh into the Classic view",
  );
  assert.ok(
    app.includes("const refreshCatalog = useCallback(() => {"),
    "CounterApp must define the catalog refresh for the current branch/counter",
  );
});

test("classic submit: the typed code reaches addByCode unchanged", () => {
  // Source-level pin (Classic audit, Nov 14; entry flow Dec 2):
  // the TYPED code must reach addByCode — pack-unit and scale
  // barcodes only resolve inside addByCode. Re-coding to the
  // product barcode silently added one base unit for a pack scan
  // and failed scale barcodes outright. Since Dec 2 (Candela
  // flow) Enter SELECTS the item first — the pick holds the
  // typed code unchanged and the add hands it to addByCode at
  // the typed qty; name picks still use entryCodeFor (they
  // carry no unit context).
  const view = readFileSync(
    new URL(
      "../app/retail/counter/ClassicCounterView.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(
    view.includes("findExactEntryMatch(products, search)") &&
      view.includes("if (entryMatch && entryMatchInfo) {"),
    "an entry Enter must check the exact product first (scale fallthrough + error text)",
  );
  assert.ok(
    view.includes("onEntrySubmit(pick.code, pickQty, pricePaisa)"),
    "the add must hand addByCode the pick's typed code at the typed qty (Dec 2: a typed Wholesale price rides as the override; Retail sends null = default price)",
  );
  assert.ok(
    view.includes("if (onEntrySubmit(code, pickQty, null)) {"),
    "a scale barcode (no product row) still adds directly with its parsed weight (Dec 25: the fallback now passes the pre-typed pending qty — addByCode ignores it for scale barcodes and uses the parsed weight)",
  );
  assert.ok(
    view.includes("pickEntry(target, null, entryCodeFor(target));"),
    "a name pick selects by its own barcode/SKU (no unit context)",
  );
  assert.ok(
    view.includes("setEntryPick({ code, product, unit });") &&
      !view.includes("bindNextAddRef"),
    "the pick holds the typed code for the add (the Nov 28 bind machinery is gone, Dec 2)",
  );
  assert.ok(
    view.includes('timeZone: "Asia/Karachi"'),
    "panel times must render in Karachi time",
  );
  assert.ok(
    view.includes('target="_blank"'),
    "printer settings must open in a new tab, never leave the counter",
  );
});
