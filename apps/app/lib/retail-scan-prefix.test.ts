// Scan letter-prefix fallback (owner Jan 2, 2027: "Bar code ye
// scan kryn to FN b utha lyta h product scan krty wkt … but bar
// code to just numeric h hmara … product scan krty wot abc waly
// word skip ho jain" — approved for till, purchase and search).
//
// Some company barcodes print a letter prefix on the box
// ("FN368463427505") while the catalog's codes are digits only.
// The shared rule (lib/retail-product-search.ts):
//   1. the FULL code matches exactly first — a real alphanumeric
//      barcode is never broken;
//   2. only a full-code miss falls back to the digits tail;
//   3. every surface resolves through the same candidates, so a
//      scan lands on the same product on till, purchase and
//      search;
//   4. the Product-not-found popup decision runs after the
//      cleaned lookup (retail-product-not-found.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  codeLookupCandidates,
  filterRetailProductSearch,
  matchesRetailProductSearch,
  retailProductSearchPatterns,
  scanCodeDigits,
  type RetailProductSearchLike,
} from "./retail-product-search.ts";
import {
  findExactEntryMatch,
  findExactEntryProduct,
} from "./retail-classic-entry.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
function read(rel: string): string {
  return readFileSync(join(repoRoot, rel), "utf8");
}

test("scanCodeDigits: only letters-then-digits carries a fallback", () => {
  assert.equal(scanCodeDigits("FN368463427505"), "368463427505");
  assert.equal(scanCodeDigits("fn368463427505"), "368463427505");
  assert.equal(scanCodeDigits("  AB1234 "), "1234");
  // Pure numeric: the code itself is the lookup, no fallback.
  assert.equal(scanCodeDigits("368463427505"), null);
  // Letters after the digits, mixed codes and names: no fallback.
  assert.equal(scanCodeDigits("368463427505FN"), null);
  assert.equal(scanCodeDigits("AB12CD34"), null);
  assert.equal(scanCodeDigits("SUGAR-1KG"), null);
  assert.equal(scanCodeDigits("rice"), null);
  assert.equal(scanCodeDigits(""), null);
});

test("codeLookupCandidates: full code first, digits tail second", () => {
  assert.deepEqual(codeLookupCandidates("FN368463427505"), [
    "FN368463427505",
    "368463427505",
  ]);
  assert.deepEqual(codeLookupCandidates("368463427505"), ["368463427505"]);
  assert.deepEqual(codeLookupCandidates("Sultan Ghee"), ["Sultan Ghee"]);
  assert.deepEqual(codeLookupCandidates("  "), []);
});

// The catalog the surfaces share: a numeric-barcode product, a
// product whose own barcode IS alphanumeric, a pack whose unit
// barcode is numeric, and a plain name product.
const PRODUCTS: (RetailProductSearchLike & { id: string })[] = [
  {
    id: "numeric",
    name: "Baby Soap",
    sku: "1001",
    barcode: "368463427505",
  },
  {
    id: "alpha",
    name: "Imported Spray",
    sku: "1002",
    barcode: "FN999888777",
  },
  {
    id: "pack",
    name: "Tea 900g",
    sku: "1003",
    barcode: "2003",
    units: [{ unit_name: "Carton", barcode: "555000111" }],
  },
  { id: "named", name: "Sultan Ghee 1kg", sku: "1004", barcode: "3004" },
];

test("search filter: an FN-prefixed scan finds the numeric product", () => {
  const hits = filterRetailProductSearch(PRODUCTS, "FN368463427505");
  assert.deepEqual(
    hits.map((p) => p.id),
    ["numeric"],
  );
  assert.equal(
    matchesRetailProductSearch(PRODUCTS[0], "FN368463427505"),
    true,
  );
  assert.equal(
    matchesRetailProductSearch(PRODUCTS[3], "FN368463427505"),
    false,
  );
});

test("search filter: an exact alphanumeric barcode wins over the digits tail", () => {
  // Both an FN-barcode product and a digits product exist for
  // FN999888777 vs 999888777: the full code must win.
  const catalog = [
    ...PRODUCTS,
    { id: "digits-twin", name: "Local Spray", sku: "1005", barcode: "999888777" },
  ];
  const hits = filterRetailProductSearch(catalog, "FN999888777");
  assert.deepEqual(
    hits.map((p) => p.id),
    ["alpha"],
  );
});

test("search filter: pure numeric scans are unchanged (exact only)", () => {
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "368463427505").map((p) => p.id),
    ["numeric"],
  );
  // No prefix suggestions while typing digits — as before.
  assert.deepEqual(filterRetailProductSearch(PRODUCTS, "3684"), []);
  assert.deepEqual(filterRetailProductSearch(PRODUCTS, "368463427506"), []);
});

test("search filter: name search is unchanged", () => {
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "sultan ghee").map((p) => p.id),
    ["named"],
  );
  assert.deepEqual(
    filterRetailProductSearch(PRODUCTS, "soap").map((p) => p.id),
    ["numeric"],
  );
});

test("classic entry: an FN scan resolves the numeric product and its pack", () => {
  const base = findExactEntryMatch(PRODUCTS, "FN368463427505");
  assert.equal(base?.product.id, "numeric");
  assert.equal(base?.code, "368463427505");
  // A pack-unit barcode behind a prefix adds the pack: the
  // matched code is the pack's own barcode.
  const pack = findExactEntryMatch(PRODUCTS, "PK555000111");
  assert.equal(pack?.product.id, "pack");
  assert.equal(pack?.code, "555000111");
  // Full-code precedence in the entry too.
  const alpha = findExactEntryMatch(PRODUCTS, "FN999888777");
  assert.equal(alpha?.product.id, "alpha");
  assert.equal(alpha?.code, "FN999888777");
  assert.equal(findExactEntryProduct(PRODUCTS, "FN000000000"), null);
});

test("SQL patterns: a prefixed code is an exact-only code query with the digits alt", () => {
  assert.deepEqual(retailProductSearchPatterns("FN368463427505"), {
    numeric: false,
    prefixedCode: true,
    contains: null,
    codePrefix: "FN368463427505",
    codeExact: "FN368463427505",
    codeExactAlt: "368463427505",
    nameWords: [],
  });
});

test("surfaces resolve through the shared candidates", () => {
  const counter = read("apps/app/app/retail/counter/CounterApp.tsx");
  assert.ok(
    counter.includes("for (const candidate of codeLookupCandidates(code))"),
    "till add/lookup paths iterate the shared candidates",
  );
  const classic = read("apps/app/app/retail/counter/ClassicCounterView.tsx");
  assert.ok(
    classic.includes("findExactEntryMatch(products, search)"),
    "classic entry resolves through the shared match",
  );
  const receive = read("apps/app/app/retail/stock/receive/ReceiveApp.tsx");
  assert.ok(
    receive.includes("codeLookupCandidates(q)"),
    "purchase (GRN) Enter resolves through the shared candidates",
  );
  const direct = read("apps/app/app/retail/stock/DirectPurchasePopup.tsx");
  assert.ok(
    direct.includes("codeLookupCandidates(code)"),
    "direct purchase scan resolves through the shared candidates",
  );
  const purchaseCounter = read(
    "apps/app/app/retail/stock/purchase-counter/PurchaseCounterApp.tsx",
  );
  assert.ok(
    purchaseCounter.includes("codeLookupCandidates(code)"),
    "purchase counter scan resolves through the shared candidates",
  );
  const returnsStore = read("apps/app/lib/retail-returns-store.ts");
  assert.ok(
    returnsStore.includes("scanCodeDigits(code)"),
    "returns code lookup retries on the digits tail",
  );
});
