// Owner Dec 14, 2026: "ye code search krta hu but ye late load
// hota h foran ku ni ata code likhny sy" — typing a code (121213)
// showed a false "No items match" and the item loaded late.
// Root cause: flat 250 ms debounce + substring ILIKE search +
// no loading state. Pins for the fix:
//  - digits-only code: no debounce, exact `barcode=` lookup first
//  - exact code already cached: shown in the same keystroke
//  - "Searching…" while loading, never a false no-match
//  - server substring search sorts exact code/SKU first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const counter = readFileSync(
  new URL("../app/retail/counter/CounterApp.tsx", import.meta.url),
  "utf8",
);
const classic = readFileSync(
  new URL("../app/retail/counter/ClassicCounterView.tsx", import.meta.url),
  "utf8",
);
const popup = readFileSync(
  new URL("../app/retail/counter/ProductListPopup.tsx", import.meta.url),
  "utf8",
);
const store = readFileSync(new URL("./retail-sale-store.ts", import.meta.url), "utf8");

test("counter search: digits-only code fires at once via exact barcode lookup", () => {
  assert.ok(counter.includes('const digitsOnly = /^\\d+$/.test(q);'));
  assert.ok(counter.includes('digitsOnly ? await fetchSlice("barcode") : null'));
  assert.ok(counter.includes("digitsOnly ? 0 : 120"));
  const effect = counter.slice(
    counter.indexOf("const searchSeqRef"),
    counter.indexOf("const loadRecent"),
  );
  assert.ok(!effect.includes("250"), "flat 250ms debounce is gone from search");
});

test("counter search: cached exact code shows instantly, pending drives Searching", () => {
  assert.ok(counter.includes("exactCodeCacheRef.current.byBarcode.get(q)"));
  assert.ok(counter.includes("setProducts([cachedExact]);"));
  assert.ok(counter.includes("const [searchPending, setSearchPending] = useState(false);"));
  assert.ok(counter.includes("searchPending={searchPending}"));
  assert.ok(counter.includes('"Searching…"'));
});

test("classic dropdown: Searching while loading, no-match only after settle", () => {
  assert.ok(classic.includes("searchPending?: boolean;"));
  assert.ok(classic.includes('searchPending\n                ? "Searching…"'));
});

test("product list popup: code fires at once, Searching while loading", () => {
  assert.ok(popup.includes('/^\\d+$/.test(q) ? 0 : 120'));
  assert.ok(popup.includes("remotePending && query.trim()"));
  assert.ok(!popup.includes("}, 250);"), "flat 250ms debounce is gone");
});

test("server substring search sorts exact code/SKU/alt/unit first", () => {
  assert.ok(store.includes("ORDER BY CASE WHEN barcode = ${exact} OR sku = ${exact}"));
  assert.ok(store.includes("FROM product_units WHERE barcode = ${exact}"));
  assert.ok(store.includes("FROM product_barcodes WHERE barcode = ${exact}"));
});

test("enter still adds exact code remotely even if dropdown never rendered", () => {
  assert.ok(classic.includes("if (onEntrySubmit(code, 1, null)) {"));
  assert.ok(classic.includes("void onEntrySubmitRemote(code, 1, null).then(entryAdded);"));
});
