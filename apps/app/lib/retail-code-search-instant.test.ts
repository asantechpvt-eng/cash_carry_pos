// Owner Dec 14, 2026: "ye code search krta hu but ye late load
// hota h foran ku ni ata code likhny sy" — typing a code (121213)
// showed a false "No items match" and the item loaded late.
// Root cause: flat 250 ms debounce + substring ILIKE search +
// no loading state. Pins for the fix:
//  - digits-only code: 35 ms debounce (speed Dec 18), exact `barcode=` lookup first
//  - exact code already cached: shown in the same keystroke
//  - "Searching…" while loading, never a false no-match
//  - server search sorts exact code/SKU first; digits are code-prefix only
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
  assert.ok(counter.includes("digitsOnly ? 35 : 120"));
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
  assert.ok(counter.includes("searchPending={searchPendingEffective}"));
  assert.ok(counter.includes('"Searching…"'));
});

test("classic dropdown: Searching while loading, no-match only after settle", () => {
  assert.ok(classic.includes("searchPending?: boolean;"));
  assert.ok(classic.includes('searchPending\n                ? "Searching…"'));
});

test("product list popup: code fires at once, Searching while loading", () => {
  assert.ok(popup.includes('/^\\d+$/.test(q) ? 35 : 120'));
  assert.ok(popup.includes("remotePending && query.trim()"));
  assert.ok(!popup.includes("}, 250);"), "flat 250ms debounce is gone");
});

test("server search sorts exact code/SKU/alt/unit first, digits prefix-only", () => {
  // (Audit fix Dec 15) Exact-first is now two bounded reads —
  // exact equality first, substring for the remaining slots —
  // not an ORDER BY CASE sort over every substring match (the
  // 18-24s counter search). Same ordering promise, indexed shape.
  assert.ok(!store.includes("ORDER BY CASE WHEN barcode"));
  assert.ok(store.includes("barcode = $1 OR sku = $1"));
  assert.ok(store.includes("FROM product_units WHERE barcode = $1"));
  assert.ok(store.includes("FROM product_barcodes WHERE barcode = $1"));
  assert.ok(store.includes("retailProductSearchPatterns(opts.q)"));
  assert.ok(store.includes("AND id <> ALL($${restValues.length})"));
});

test("enter still adds exact code remotely even if dropdown never rendered", () => {
  // (Dec 25) The fallback carries the pre-typed pending QTY
  // (pickQty), not a hardcoded 1 — see retail-scan-preset-qty.
  assert.ok(classic.includes("if (onEntrySubmit(code, pickQty, null)) {"));
  assert.ok(classic.includes("void onEntrySubmitRemote(code, pickQty, null).then(entryAdded);"));
});

test("no false no-match frame before the effect runs (settled query)", () => {
  assert.ok(counter.includes("const [settledSearch, setSettledSearch] = useState"));
  assert.ok(counter.includes("settledSearch !== search.trim()"));
});

test("exact code match renders a visible row in Classic", () => {
  assert.ok(classic.includes('id="classic-entry-exact"'));
  assert.ok(classic.includes('aria-label="Exact code match"'));
});

test("cards grid + classic name lookup include nested child name/barcode", () => {
  assert.ok(counter.includes("filterRetailProductSearch(inDept, q)"));
  const entry = readFileSync(new URL("./retail-classic-entry.ts", import.meta.url), "utf8");
  assert.ok(entry.includes("filterRetailProductSearch(products, q)"));
  const search = readFileSync(new URL("./retail-product-search.ts", import.meta.url), "utf8");
  assert.ok(search.includes("containsQuery(u.unit_name, q)"));
});

test("speed Dec 18: shared in-flight slice, pending-code guard, name search from 2 chars", () => {
  // One in-flight fetch per branch|counter|param|value shared by
  // search, Enter-add, lookup and the popups.
  assert.ok(counter.includes("const fetchCounterSlice = useCallback("));
  assert.ok(counter.includes("`${branchId}|${counterNo}|${param}|${value}|${opts?.rates ? \"rates\" : \"\"}`"));
  assert.ok(counter.includes("sliceInFlightRef"));
  // Double Enter joins the first add instead of adding twice.
  assert.ok(counter.includes("addByCodeInFlightRef"));
  assert.ok(counter.includes("const pending = addByCodeInFlightRef.current.get(pendingKey);"));
  // Name substring search only from 2 characters, digits exact
  // at any length, in both the counter search and the popup.
  assert.ok(counter.includes("if (!digitsOnly && q.length < 2 && !cachedExact)"));
  assert.ok(counter.includes("if (!q || (!digitsOnly && q.length < 2)) return [];"));
  assert.ok(popup.includes("!/^\\d+$/.test(q) && q.length < 2"));
});

test("speed Dec 18: afterSale never refetches the counter, recent prepends locally", () => {
  const afterSale = counter.slice(
    counter.indexOf("const afterSale"),
    counter.indexOf("const queueOfflineSale"),
  );
  assert.ok(!afterSale.includes("void load("), "no per-sale catalog refetch");
  assert.ok(!afterSale.includes("loadRecent()"), "no per-sale recent refetch");
  assert.ok(afterSale.includes("completedSale"));
  assert.ok(afterSale.includes("applyLocalStockDelta(deltas)"));
});

test("speed Dec 18: manual-return remote search asks for last-sale rates, plain search does not", () => {
  assert.ok(counter.includes('if (opts?.rates) params.set("rates", "1");'));
  assert.ok(counter.includes("searchCounterProducts(q, { rates: true })"));
  assert.ok(counter.includes("fetchRemoteProducts={searchCounterProductsWithRates}"));
  // Product List paths stay plain (no rates cost per keystroke).
  assert.ok(counter.includes("onSearchProducts={searchCounterProducts}"));
  assert.ok(counter.includes("fetchRemoteProducts={searchCounterProducts}"));
  // The return default rate still reads last_sale_rates first.
  assert.ok(counter.includes('product.last_sale_rates?.[unit?.id ?? ""]'));
});
