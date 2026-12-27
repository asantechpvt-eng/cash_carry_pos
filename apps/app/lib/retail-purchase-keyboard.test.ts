// Purchase Counter keyboard flow (owner Dec 28, 2026): the
// whole purchase entry runs on the keyboard alone — search,
// ArrowUp/Down select in the dropdown, Enter adds, the added
// row is the selected grid row, + / − step its quantity,
// arrows walk the grid selection. Mouse never needed.
//
// The component's handlers are thin wrappers over
// lib/retail-purchase-keyboard.ts; this file proves the pure
// decisions AND walks one complete purchase entry through
// them keystroke by keystroke, then pins the wiring in
// PurchaseCounterApp.tsx.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  arrowsTargetGrid,
  qtyAfterStep,
  qtyStepForKey,
  stepIndex,
} from "./retail-purchase-keyboard.ts";
import { filterRetailProductSearch } from "./retail-product-search.ts";

const counter = readFileSync(
  new URL("../app/retail/stock/purchase-counter/PurchaseCounterApp.tsx", import.meta.url),
  "utf8",
);

// ---------- pure decisions ----------------------------------

test("stepIndex clamps at both ends and survives an empty list", () => {
  assert.equal(stepIndex(0, 1, 3), 1);
  assert.equal(stepIndex(2, 1, 3), 2);
  assert.equal(stepIndex(0, -1, 3), 0);
  assert.equal(stepIndex(0, 1, 0), 0);
});

test("qtyAfterStep is the grid buttons' own arithmetic (3-decimal, floor 0)", () => {
  assert.equal(qtyAfterStep(1, 1), 2);
  assert.equal(qtyAfterStep(1, -1), 0);
  assert.equal(qtyAfterStep(0, -1), 0);
  assert.equal(qtyAfterStep(2.5, 1), 3.5);
  assert.equal(qtyAfterStep(0.333, 1), 1.333);
});

test("qtyStepForKey: + / − drive qty only when the keys are not busy typing", () => {
  // Right after an add: search focused but EMPTY → keys drive qty.
  assert.equal(qtyStepForKey({ key: "+", searchText: "", targetIsSearch: true, targetIsField: true }), 1);
  assert.equal(qtyStepForKey({ key: "-", searchText: "", targetIsSearch: true, targetIsField: true }), -1);
  // Typing a product name: the keys type, they never touch qty.
  assert.equal(qtyStepForKey({ key: "+", searchText: "coca-cola", targetIsSearch: true, targetIsField: true }), 0);
  assert.equal(qtyStepForKey({ key: "-", searchText: "7up - lemon", targetIsSearch: true, targetIsField: true }), 0);
  // Editing any other field: the keys belong to the field.
  assert.equal(qtyStepForKey({ key: "+", searchText: "", targetIsSearch: false, targetIsField: true }), 0);
  // Focus on the page body (no field): keys drive qty.
  assert.equal(qtyStepForKey({ key: "+", searchText: "", targetIsSearch: false, targetIsField: false }), 1);
  // Not quantity keys at all.
  assert.equal(qtyStepForKey({ key: "a", searchText: "", targetIsSearch: true, targetIsField: true }), 0);
  assert.equal(arrowsTargetGrid(true), false);
  assert.equal(arrowsTargetGrid(false), true);
});

// ---------- one full purchase, keyboard only ----------------

test("FULL keyboard-only purchase entry: search → arrows → Enter → +/− qty → next item", () => {
  const catalog = [
    { id: "a", name: "Sultan Banaspati Ghee 1kg", sku: "2001", barcode: "100000" },
    { id: "b", name: "Sultan Ghee Tin 5kg", sku: "2002", barcode: "100001" },
    { id: "c", name: "Tapal Tea 250g", sku: "2004", barcode: "100002" },
  ];
  // Screen state, driven exactly the way the handlers drive it.
  let search = "";
  let dropHighlight = 0;
  let selectedLineId: string | null = null;
  const lines: { id: string; qty: number }[] = [];
  const add = (p: { id: string }) => {
    if (!lines.some((l) => l.id === p.id)) lines.push({ id: p.id, qty: 1 });
    selectedLineId = p.id;
    search = "";
    dropHighlight = 0;
  };
  const pressQtyKey = (key: string) => {
    const step = qtyStepForKey({
      key,
      searchText: search,
      targetIsSearch: true,
      targetIsField: true,
    });
    if (step === 0) return;
    const line = lines.find((l) => l.id === selectedLineId) ?? lines[lines.length - 1];
    if (line) line.qty = qtyAfterStep(line.qty, step);
  };

  // 1) Type a name — suggestions appear.
  search = "sultan ghee";
  const matches = filterRetailProductSearch(catalog, search);
  assert.deepEqual(matches.map((p) => p.id), ["a", "b"]);

  // 2) ArrowDown once → the SECOND suggestion is highlighted;
  //    Enter adds the highlighted one (not the first).
  dropHighlight = stepIndex(dropHighlight, 1, matches.length);
  assert.equal(dropHighlight, 1);
  add(matches[dropHighlight]);
  assert.deepEqual(lines, [{ id: "b", qty: 1 }]);
  assert.equal(selectedLineId, "b");
  assert.equal(search, "");

  // 3) + + + then − : the selected row's qty follows the keys.
  pressQtyKey("+");
  pressQtyKey("+");
  pressQtyKey("+");
  pressQtyKey("-");
  assert.deepEqual(lines, [{ id: "b", qty: 3 }]);

  // 4) Scan the next item's exact barcode + Enter → added and
  //    selected; the first row is untouched.
  search = "100002";
  const exact = filterRetailProductSearch(catalog, search);
  assert.deepEqual(exact.map((p) => p.id), ["c"]);
  add(exact[0]);
  assert.deepEqual(lines, [
    { id: "b", qty: 3 },
    { id: "c", qty: 1 },
  ]);
  assert.equal(selectedLineId, "c");

  // 5) ArrowUp (empty search → grid) walks the selection back
  //    to the first row; + raises THAT row.
  const idx = Math.max(0, lines.findIndex((l) => l.id === selectedLineId));
  selectedLineId = lines[stepIndex(idx, -1, lines.length)].id;
  assert.equal(selectedLineId, "b");
  pressQtyKey("+");
  assert.deepEqual(lines, [
    { id: "b", qty: 4 },
    { id: "c", qty: 1 },
  ]);
});

// ---------- component wiring pins ---------------------------

test("PurchaseCounterApp wires the keyboard flow end to end", () => {
  assert.match(counter, /from "@\/lib\/retail-purchase-keyboard";/);
  assert.match(counter, /const \[dropHighlight, setDropHighlight\] = useState\(0\)/);
  assert.match(counter, /const \[selectedLineId, setSelectedLineId\] = useState<string \| null>\(null\)/);
  // Search arrows: dropdown when matches show, grid otherwise.
  assert.match(counter, /if \(arrowsTargetGrid\(dropdownMatches\.length === 0\)\)/);
  assert.match(counter, /data-drop-idx=\{idx\}/);
  assert.match(counter, /onMouseEnter=\{\(\) => setDropHighlight\(idx\)\}/);
  // Enter prefers the highlighted match.
  assert.match(counter, /const highlighted = dropdownMatches\[Math\.min\(dropHighlight, dropdownMatches\.length - 1\)\];/);
  // Adding selects the row; the qty keys run through the
  // shared decision + arithmetic.
  assert.match(counter, /setSelectedLineId\(p\.id\);\n  \}/);
  assert.match(counter, /const step = qtyStepForKey\(\{/);
  assert.match(counter, /updateLine\(line\.product\.id, \{ qty: qtyAfterStep\(line\.qty, step\) \}\);/);
  // Grid rows are selectable and visibly selected.
  assert.match(counter, /data-line-id=\{l\.product\.id\}/);
  assert.match(counter, /l\.product\.id === selectedLineId \? "rounded-lg bg-inset\/70" : ""/);
  // The + / − buttons use the same step arithmetic now.
  assert.match(counter, /updateLine\(l\.product\.id, \{ qty: qtyAfterStep\(l\.qty, -1\) \}\)/);
  assert.match(counter, /updateLine\(l\.product\.id, \{ qty: qtyAfterStep\(l\.qty, 1\) \}\)/);
});
