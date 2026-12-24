// Source pins for the purchase supplier suggestion combobox
// (owner Dec 24, 2026: supplier name likhne se neeche existing
// suppliers ki suggestions aani chahiye). Both purchase supplier
// fields — Purchase Counter and Add Purchase — must carry the
// suggestion dropdown with click + Enter + arrow selection, and
// neither may keep the old separate "select a supplier" dropdown.
// Run: node --test lib/retail-purchase-supplier-suggest.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const counter = readFileSync(
  new URL("../app/retail/stock/purchase-counter/PurchaseCounterApp.tsx", import.meta.url),
  "utf8",
);
const receive = readFileSync(
  new URL("../app/retail/stock/receive/ReceiveApp.tsx", import.meta.url),
  "utf8",
);

for (const [name, src] of [
  ["PurchaseCounterApp", counter],
  ["ReceiveApp", receive],
] as const) {
  test(`${name}: supplier field is a suggestion combobox`, () => {
    assert.match(src, /supplierSuggestions\(suppliers, supplierName\)/);
    assert.match(src, /data-supplier-idx=\{idx\}/);
    assert.match(src, /role="combobox"/);
    // Arrow keys move the highlight, Enter picks it.
    assert.match(src, /e\.key === "ArrowDown" \|\| e\.key === "ArrowUp"/);
    assert.match(src, /supplierMatches\[supHighlight\] \?\? supplierMatches\[0\]/);
    // Selecting fills both the name and the id.
    assert.match(src, /setSupplierName\(s\.name\);\s*setSupplierId\(s\.id\);/);
  });

  test(`${name}: the old separate supplier select is gone`, () => {
    assert.doesNotMatch(src, /Select a supplier/);
    assert.doesNotMatch(src, /Or select an existing supplier/);
  });
}

test("suggestions show phone and address so same-name suppliers can be told apart", () => {
  for (const src of [counter, receive]) {
    assert.match(src, /s\.phone \? s\.phone : "No phone"/);
    assert.match(src, /s\.address \? ` · \$\{s\.address\}` : ""/);
  }
});
