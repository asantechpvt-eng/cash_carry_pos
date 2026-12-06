// Unit tests for till item search (lib/item-search.ts): name search
// (original behaviour) + item-CODE search with normalization and
// exact-first ranking. Run: node --test lib/item-search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  codeMatchTier,
  filterTillItems,
  itemDisplayCode,
  normalizeCodeDigits,
  type TillSearchItem,
} from "./item-search.ts";

function item(name: string, sku: string | null = null, category_id: string | null = "c1"): TillSearchItem {
  return { name, sku, category_id };
}

// 36 sku-less items: codes are positional, #001…#036 — the KKR menu
// shape from the owner's report (he typed "24" hunting item #024).
const MENU: TillSearchItem[] = Array.from({ length: 36 }, (_, i) =>
  item(`Dish ${i + 1}`),
);
MENU[23] = item("Chicken White Karahi"); // #024
MENU[5] = item("Chicken Karahi"); // #006
MENU[9] = item("Deal 24 Special", null, "c2"); // #010 — name carries "24"

test("itemDisplayCode: sku wins, else zero-padded position", () => {
  assert.equal(itemDisplayCode(null, 0), "#001");
  assert.equal(itemDisplayCode(null, 23), "#024");
  assert.equal(itemDisplayCode("CB-24", 23), "#CB-24");
});

test("normalizeCodeDigits: strips # and leading zeros, rejects non-numbers", () => {
  assert.equal(normalizeCodeDigits("24"), "24");
  assert.equal(normalizeCodeDigits("024"), "24");
  assert.equal(normalizeCodeDigits("#024"), "24");
  assert.equal(normalizeCodeDigits("  #007 "), "7");
  assert.equal(normalizeCodeDigits("0"), "0");
  assert.equal(normalizeCodeDigits("chicken"), null);
  assert.equal(normalizeCodeDigits("24a"), null);
  assert.equal(normalizeCodeDigits(""), null);
  assert.equal(normalizeCodeDigits("#"), null);
});

test("codeMatchTier: 24 / 024 / #024 are all the exact code of item #024", () => {
  const target = MENU[23];
  for (const q of ["24", "024", "#024", " #24 "]) {
    assert.equal(codeMatchTier(target, 23, q), 0, `query ${q}`);
  }
  // …and not of its neighbours.
  assert.equal(codeMatchTier(MENU[22], 22, "24"), -1);
  assert.equal(codeMatchTier(MENU[24], 24, "24"), -1);
});

test("codeMatchTier: partial digit prefix is tier 1, exact still wins", () => {
  const item240 = item("Future Dish"); // position 240 in a big menu
  assert.equal(codeMatchTier(item240, 239, "24"), 1);
  assert.equal(codeMatchTier(item240, 239, "240"), 0);
  assert.equal(codeMatchTier(item240, 239, "0240"), 0);
});

test("codeMatchTier: sku items match by sku text", () => {
  const skuItem = item("Cola 1.5L", "CB-24");
  assert.equal(codeMatchTier(skuItem, 0, "cb-24"), 0);
  assert.equal(codeMatchTier(skuItem, 0, "#CB-24"), 0);
  assert.equal(codeMatchTier(skuItem, 0, "24"), 1); // sku contains it
  assert.equal(codeMatchTier(skuItem, 0, "pepsi"), -1);
});

test("filterTillItems: no search = category filter only, menu order kept", () => {
  assert.equal(filterTillItems(MENU, { categoryFilter: "all", search: "" }).length, 36);
  const c2 = filterTillItems(MENU, { categoryFilter: "c2", search: "" });
  assert.deepEqual(c2.map((i) => i.name), ["Deal 24 Special"]);
});

test("filterTillItems: typing 24 finds item #024 FIRST (owner's case)", () => {
  const out = filterTillItems(MENU, { categoryFilter: "all", search: "24" });
  assert.equal(out[0].name, "Chicken White Karahi");
  // The name match ("Deal 24 Special") still shows, ranked after the code hit.
  assert.ok(out.some((i) => i.name === "Deal 24 Special"));
  assert.ok(out.indexOf(MENU[9]) > out.indexOf(MENU[23]));
});

test("filterTillItems: 024 and #024 behave exactly like 24", () => {
  for (const q of ["024", "#024"]) {
    const out = filterTillItems(MENU, { categoryFilter: "all", search: q });
    assert.equal(out[0].name, "Chicken White Karahi", `query ${q}`);
  }
});

test("filterTillItems: name search unchanged (case-insensitive substring)", () => {
  const out = filterTillItems(MENU, { categoryFilter: "all", search: "karahi" });
  assert.deepEqual(out.map((i) => i.name), ["Chicken Karahi", "Chicken White Karahi"]);
  const upper = filterTillItems(MENU, { categoryFilter: "all", search: "KARAHI" });
  assert.deepEqual(upper.map((i) => i.name), ["Chicken Karahi", "Chicken White Karahi"]);
});

test("filterTillItems: search respects the category filter", () => {
  // #024 lives in c1; searching its code inside c2 finds nothing.
  const out = filterTillItems(MENU, { categoryFilter: "c2", search: "24" });
  assert.deepEqual(out.map((i) => i.name), ["Deal 24 Special"]);
});

test("filterTillItems: a query that matches nothing returns empty", () => {
  assert.deepEqual(filterTillItems(MENU, { categoryFilter: "all", search: "999" }), []);
  assert.deepEqual(filterTillItems(MENU, { categoryFilter: "all", search: "sushi" }), []);
});
