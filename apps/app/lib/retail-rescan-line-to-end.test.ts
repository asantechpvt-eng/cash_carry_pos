// Dec 6, 2026 — owner order (live cashcarry): "scan sy jb item
// add kisi item m update ho quantity scan sy likh 5 item add ho
// gy hn or customer 2nd item mn kuch quantity or scan krvata h
// to 2nd item wala item end pr ay update ho k" — when an item
// already on the bill is scanned again (its quantity grows),
// that line must come to the END of the bill with the updated
// quantity, so the cashier sees the just-scanned item at the
// bottom.
//
// The reorder itself is the tally rule in lib/retail-bill.ts
// (addBillLine merges + moves to the bottom; pinned by
// retail-bill.test.ts since Oct 2026). What this train adds is
// the FOLLOW-THROUGH the owner was missing on screen:
//
//   1. The moved line becomes the SELECTED line — addLine never
//      set selectedLineKey, so once a line was clicked the
//      highlight and the rail panel (Items Disc, F6 cost, F8
//      profit, On Hand) stayed pinned to that older line while
//      re-scans moved other lines to the bottom.
//   2. The Classic grid scrolls to the bottom after an add —
//      the scroll-to-bottom effect only drove the Cards list
//      (billListRef), so with many lines the moved-to-bottom
//      line sat below the Classic grid's fold.
//
// Both ride the existing addLine flags (billTouchedRef's
// sibling selectTouchedLineRef), so every add path — barcode
// scan, search + Enter, Item ID + Enter, card/list pick,
// scale barcode, floating-price replay — behaves identically
// in Classic and Cards. Held bills keep their saved order
// (reorder happens only on a live add); stepper edits never
// reorder or reselect.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url), "utf8");

const counterApp = read("../app/retail/counter/CounterApp.tsx");
const classic = read("../app/retail/counter/ClassicCounterView.tsx");

// --- The merge-move itself stays in addBillLine -------------------
test("re-scan merge + move-to-end stays the addBillLine tally rule (every add path funnels through addLine)", () => {
  assert.ok(
    counterApp.includes("const merged = addBillLine(prev, incoming, { separatePerScan });"),
    "addLine still merges through addBillLine (qty grows, line moves to the bottom)",
  );
  assert.ok(
    counterApp.includes(
      "return [...prev.slice(0, idx), ...prev.slice(idx + 1), mergedLine];",
    ),
    "the custom-rate merge path also moves the merged line to the bottom",
  );
});

// --- The touched line becomes the selected line -------------------
test("addLine marks the touched line for selection; the lines effect selects the last line", () => {
  assert.ok(
    counterApp.includes("const selectTouchedLineRef = useRef(false);"),
    "the select-touched flag exists beside billTouchedRef",
  );
  assert.ok(
    counterApp.includes(
      "billTouchedRef.current = true;\n      selectTouchedLineRef.current = true;",
    ),
    "addLine sets the flag exactly where it marks the bill touched (after the floating-price early return, so only landed lines count)",
  );
  assert.ok(
    counterApp.includes("if (selectTouchedLineRef.current) {") &&
      counterApp.includes(
        "setSelectedLineKey(\n        lines.length > 0 ? lines[lines.length - 1].key : null,\n      );",
      ),
    "the lines effect selects the last line (the just-added / merge-moved line) and clears the flag",
  );
});

// --- The Classic grid scrolls to the bottom after an add ----------
test("the Classic grid scroll container is ref'd and scrolled to the bottom after an add (Cards parity)", () => {
  assert.ok(
    counterApp.includes("const classicGridRef = useRef<HTMLDivElement>(null);"),
    "CounterApp owns the Classic grid ref",
  );
  assert.ok(
    counterApp.includes("billGridRef={classicGridRef}"),
    "the ref is handed to ClassicCounterView",
  );
  assert.ok(
    counterApp.includes("const grid = classicGridRef.current;") &&
      counterApp.includes("if (grid) grid.scrollTop = grid.scrollHeight;"),
    "the add effect scrolls the Classic grid to the bottom alongside the Cards list",
  );
  assert.ok(
    classic.includes("billGridRef?: RefObject<HTMLDivElement | null>;") &&
      classic.includes("ref={billGridRef}"),
    "ClassicCounterView accepts the ref and attaches it to the grid scroll container",
  );
});
