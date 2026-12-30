// Unit tests for the retail bill ordering rule
// (lib/retail-bill.ts): scan order top-to-bottom, a repeat scan
// increments AND moves the line to the bottom, stepper edits and
// removals never reorder the rest.
// Run: node --test lib/retail-bill.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addBillLine,
  computeBillDiscountPaisa,
  duplicateRateLine,
  convertLineUnitQty,
  formatBillQty,
  isQtyTextAllowed,
  multiSumForProduct,
  parseBillDiscountInput,
  qtyFromAmountPaisa,
  qtyFromText,
  receiptPercentBasePaisa,
  resolveBillDiscountPaisa,
  totalBillUnits,
  updateBillLineQty,
  type BillLineIdentity,
} from "./retail-bill.ts";
import { rupeesToPaisa } from "./money.ts";
import { qtyStepForBaseUnit, stockBadge } from "./retail-sale.ts";

interface Line extends BillLineIdentity {
  name: string;
}

const line = (
  key: string,
  productId: string,
  qty: number,
  unitId: string | null = null,
): Line => ({ key, productId, unitId, qty, name: productId });

const keys = (lines: readonly Line[]) => lines.map((l) => l.key);
const qtys = (lines: readonly Line[]) => lines.map((l) => l.qty);

test("bill order: a new scan appends at the bottom, earlier lines keep their order", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "sugar", 1));
  bill = addBillLine(bill, line("b", "coke", 1));
  bill = addBillLine(bill, line("c", "surf", 1));
  assert.deepEqual(keys(bill), ["a", "b", "c"]);
  assert.deepEqual(qtys(bill), [1, 1, 1]);
});

test("bill order: a repeat scan increments the quantity and moves the line to the bottom", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "sugar", 1));
  bill = addBillLine(bill, line("b", "coke", 1));
  bill = addBillLine(bill, line("c", "surf", 1));
  // Sugar scanned again: qty 2, and Sugar's line is now LAST.
  bill = addBillLine(bill, line("d", "sugar", 1));
  assert.deepEqual(keys(bill), ["b", "c", "a"]);
  assert.deepEqual(qtys(bill), [1, 1, 2]);
  // The surviving line keeps its original key (identity is the line's).
  assert.equal(bill[2].key, "a");
});

test("bill order: an add of qty > 1 for an existing item merges and moves to the bottom", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "milk", 1));
  bill = addBillLine(bill, line("b", "bread", 1));
  bill = addBillLine(bill, line("c", "milk", 3));
  assert.deepEqual(keys(bill), ["b", "a"]);
  assert.deepEqual(qtys(bill), [1, 4]);
});

test("bill order: the same product in a different unit is its own line, appended", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "coke", 1));
  bill = addBillLine(bill, line("b", "coke", 1, "pack6"));
  bill = addBillLine(bill, line("c", "coke", 2, "pack6"));
  // Base-unit line untouched on top; the pack line merged at the bottom.
  assert.deepEqual(keys(bill), ["a", "b"]);
  assert.deepEqual(qtys(bill), [1, 3]);
});

test("bill order: quantities add without float noise", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "flour", 0.1));
  bill = addBillLine(bill, line("b", "flour", 0.2));
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 0.3);
});

test("bill edits: stepper qty changes never reorder the other lines", () => {
  const bill = [
    line("a", "sugar", 2),
    line("b", "coke", 1),
    line("c", "surf", 1),
  ];
  const edited = updateBillLineQty(bill, "b", 5);
  assert.deepEqual(keys(edited), ["a", "b", "c"]);
  assert.deepEqual(qtys(edited), [2, 5, 1]);
});

test("bill edits: removal keeps the remaining lines in their order", () => {
  const bill = [
    line("a", "sugar", 2),
    line("b", "coke", 1),
    line("c", "surf", 1),
  ];
  assert.deepEqual(keys(updateBillLineQty(bill, "b", 0)), ["a", "c"]);
  assert.deepEqual(keys(updateBillLineQty(bill, "b", Number.NaN)), [
    "a",
    "c",
  ]);
});

// (Dec 3, owner order) Negative qty in the grid = a return line
// on the same bill (exchange / replace flow). The line stays,
// in place, with its negative quantity.
test("bill edits: a negative qty keeps the line as a return line", () => {
  const bill = [
    line("a", "sugar", 2),
    line("b", "coke", 1),
    line("c", "surf", 1),
  ];
  const returned = updateBillLineQty(bill, "b", -1);
  assert.deepEqual(keys(returned), ["a", "b", "c"]);
  assert.deepEqual(qtys(returned), [2, -1, 1]);
  // Fractional returns (kg goods) keep their 3dp quantity.
  assert.deepEqual(qtys(updateBillLineQty(bill, "a", -0.345)), [-0.345, 1, 1]);
  // Back to positive is just another edit — order never moves.
  assert.deepEqual(qtys(updateBillLineQty(returned, "b", 3)), [2, 3, 1]);
  // A sub-milli qty rounds to zero and removes, like a typed 0.
  assert.deepEqual(keys(updateBillLineQty(bill, "b", -0.0004)), ["a", "c"]);
});

test("bill tally: scanning a return line's product back cancels it at zero", () => {
  let bill = [line("a", "sugar", 2), line("b", "coke", -1)];
  // +1 coke merges into the -1 return line: exactly zero, gone.
  bill = addBillLine(bill, line("c", "coke", 1));
  assert.deepEqual(keys(bill), ["a"]);
  // A partial scan-back only shrinks the return.
  bill = addBillLine(bill, line("d", "coke", -2));
  bill = addBillLine(bill, line("e", "coke", 1));
  assert.deepEqual(qtys(bill), [2, -1]);
});

test("bill tally: total units is the sum of quantities, not the line count", () => {
  assert.equal(
    totalBillUnits([{ qty: 2 }, { qty: 1 }, { qty: 2.5 }]),
    5.5,
  );
  assert.equal(totalBillUnits([]), 0);
  assert.equal(totalBillUnits([{ qty: 0.1 }, { qty: 0.2 }]), 0.3);
});

test("bill tally: quantity display keeps whole numbers whole", () => {
  assert.equal(formatBillQty(9), "9");
  assert.equal(formatBillQty(1), "1");
  assert.equal(formatBillQty(2.5), "2.5");
  assert.equal(formatBillQty(0.25), "0.25");
});

test("bill discount: rupees pass through, clamped to the subtotal, never negative", () => {
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "rupees", value: 2500 }), 2500);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "rupees", value: 15000 }), 10000);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "rupees", value: -500 }), 0);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "rupees", value: null }), 0);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 0, mode: "rupees", value: 100 }), 0);
});

test("bill discount: percent is taken on the subtotal and rounded to the nearest paisa", () => {
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "percent", value: 10 }), 1000);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 9999, mode: "percent", value: 10 }), 1000); // 999.9 -> 1000
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "percent", value: 0 }), 0);
  assert.equal(computeBillDiscountPaisa({ subtotalPaisa: 10000, mode: "percent", value: null }), 0);
});

test("bill discount: % Age Allowed off zeroes a percent discount, flat rupees untouched (Dec 3)", () => {
  // Owner screenshot: Rs 1,850 bill, % Age OFF, Receipt Disc 2%
  // typed — the −Rs 37 must NOT apply.
  assert.equal(
    computeBillDiscountPaisa({ subtotalPaisa: 185000, mode: "percent", value: 2, percentAllowed: false }),
    0,
  );
  assert.equal(
    computeBillDiscountPaisa({ subtotalPaisa: 185000, mode: "percent", value: 2, percentAllowed: true }),
    3700,
  );
  // Absent flag = allowed (older callers unchanged).
  assert.equal(
    computeBillDiscountPaisa({ subtotalPaisa: 185000, mode: "percent", value: 2 }),
    3700,
  );
  // Flat rupees discount is not a percentage — the tick never gates it.
  assert.equal(
    computeBillDiscountPaisa({ subtotalPaisa: 185000, mode: "rupees", value: 3700, percentAllowed: false }),
    3700,
  );
});

test("resolve (server): % Age off zeroes a sent percent discount; on recomputes it; rupees pass", () => {
  // The store's backstop: a % discount sent with the tick off is 0,
  // whatever paisa figure rode along.
  assert.equal(
    resolveBillDiscountPaisa({ subtotalPaisa: 185000, discountPaisa: 3700, mode: "percent", percent: 2, percentAllowed: false }),
    0,
  );
  // Tick on: the percent is recomputed from the resolved gross,
  // not trusted from the client's figure.
  assert.equal(
    resolveBillDiscountPaisa({ subtotalPaisa: 185000, discountPaisa: 999999, mode: "percent", percent: 2, percentAllowed: true }),
    3700,
  );
  // Percent mode without a percent value falls back to the clamped
  // client figure (older callers).
  assert.equal(
    resolveBillDiscountPaisa({ subtotalPaisa: 185000, discountPaisa: 3700, mode: "percent", percentAllowed: true }),
    3700,
  );
  // Rupees mode + tick off: flat discount still lands.
  assert.equal(
    resolveBillDiscountPaisa({ subtotalPaisa: 185000, discountPaisa: 5000, mode: "rupees", percentAllowed: false }),
    5000,
  );
  // No mode at all (pre-gate bodies): clamped client figure, as before.
  assert.equal(
    resolveBillDiscountPaisa({ subtotalPaisa: 10000, discountPaisa: 15000 }),
    10000,
  );
});

test("receipt % applies on the NET after line + scheme discounts (audit fix Dec 6)", () => {
  // The audit's own numbers: Milk ×2 = Rs 560 gross, line discount
  // Rs 50 (net 510), Receipt Disc 10% → Rs 51 → total Rs 459.
  // On the old gross base it took Rs 56 → total Rs 454.
  const base = receiptPercentBasePaisa({
    discountableNetPaisa: 51000,
    schemeDiscountPaisa: 0,
  });
  assert.equal(base, 51000);
  assert.equal(
    computeBillDiscountPaisa({
      subtotalPaisa: 56000,
      percentBasePaisa: base,
      mode: "percent",
      value: 10,
      percentAllowed: true,
    }),
    5100,
  );
  // 56000 − 5000 (line) − 5100 (receipt %) = 45900.
  assert.equal(56000 - 5000 - 5100, 45900);
  // Scheme / Default Discount saving comes off the base too:
  // net 510 − scheme 10 → base 500 → 10% = Rs 50.
  assert.equal(
    receiptPercentBasePaisa({
      discountableNetPaisa: 51000,
      schemeDiscountPaisa: 1000,
    }),
    50000,
  );
  assert.equal(
    computeBillDiscountPaisa({
      subtotalPaisa: 56000,
      percentBasePaisa: 50000,
      mode: "percent",
      value: 10,
      percentAllowed: true,
    }),
    5000,
  );
  // The base never goes below zero.
  assert.equal(
    receiptPercentBasePaisa({
      discountableNetPaisa: 1000,
      schemeDiscountPaisa: 5000,
    }),
    0,
  );
  // Flat rupees discount is untouched by the percent base.
  assert.equal(
    computeBillDiscountPaisa({
      subtotalPaisa: 56000,
      percentBasePaisa: 51000,
      mode: "rupees",
      value: 5000,
      percentAllowed: true,
    }),
    5000,
  );
  // Server resolve: percent recomputed on the net base, not the
  // client's figure and not the gross.
  assert.equal(
    resolveBillDiscountPaisa({
      subtotalPaisa: 56000,
      percentBasePaisa: 51000,
      discountPaisa: 5600,
      mode: "percent",
      percent: 10,
      percentAllowed: true,
    }),
    5100,
  );
  // % Age off still zeroes it, base or no base.
  assert.equal(
    resolveBillDiscountPaisa({
      subtotalPaisa: 56000,
      percentBasePaisa: 51000,
      discountPaisa: 5100,
      mode: "percent",
      percent: 10,
      percentAllowed: false,
    }),
    0,
  );
});

test("bill discount: percent input parses as a number 0-100, garbage discounts nothing", () => {
  assert.equal(parseBillDiscountInput("percent", "10", rupeesToPaisa), 10);
  assert.equal(parseBillDiscountInput("percent", " 12.5 ", rupeesToPaisa), 12.5);
  assert.equal(parseBillDiscountInput("percent", "150", rupeesToPaisa), 100);
  assert.equal(parseBillDiscountInput("percent", "-5", rupeesToPaisa), null);
  assert.equal(parseBillDiscountInput("percent", "ten", rupeesToPaisa), null);
  assert.equal(parseBillDiscountInput("percent", "", rupeesToPaisa), null);
  assert.equal(parseBillDiscountInput("rupees", "25", rupeesToPaisa), 2500);
  assert.equal(parseBillDiscountInput("rupees", "abc", rupeesToPaisa), null);
});

test("direct add (click, no dialog): first click adds one line, qty 1, base unit", () => {
  // The counter's pick flow is addLine(product, null, 1) — one base
  // unit, no dialog state. It funnels through addBillLine, so the
  // click path is proven here at the merge point it shares with
  // the barcode rule.
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "dawn-bread", 1));
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 1);
  assert.equal(bill[0].unitId, null);
  assert.equal(bill[0].key, "a");
});

test("direct add (click, no dialog): second click merges to qty 2, one line, moved to bottom", () => {
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "dawn-bread", 1));
  bill = addBillLine(bill, line("b", "milkpak", 1));
  // Second click on Dawn Bread: qty 2, still one line, now LAST.
  bill = addBillLine(bill, line("c", "dawn-bread", 1));
  assert.equal(bill.length, 2);
  assert.deepEqual(keys(bill), ["b", "a"]);
  assert.deepEqual(qtys(bill), [1, 2]);
  assert.equal(bill[1].key, "a");
});

test("direct add: a weight-unit product (kg) direct-adds 1 kg and the bill stepper uses its 0.25 step", () => {
  // A click on Cheeni Khuli adds 1 kg (not 1 g, not a dialog qty).
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "cheeni-khuli", 1));
  assert.equal(bill[0].qty, 1);
  bill = addBillLine(bill, line("b", "cheeni-khuli", 1));
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 2);
  // The bill rail's stepper for this line uses the kg step.
  assert.equal(qtyStepForBaseUnit("kg"), 0.25);
  assert.equal(qtyStepForBaseUnit("g"), 0.25);
  assert.equal(qtyStepForBaseUnit("piece"), 1);
});

test("direct add: out-of-stock stays disabled — the badge the counter disables on", () => {
  // CounterApp disables a card/row exactly when
  // stockBadge(stock_qty) === "Out of Stock"; that wiring is
  // unchanged by the direct-add change, and the predicate is:
  assert.equal(stockBadge(0), "Out of Stock");
  assert.equal(stockBadge(-1), "Out of Stock");
  assert.equal(stockBadge(3), "Low");
  assert.equal(stockBadge(20), "Available");
});

// Unit conversion + sell-by-amount (Candela completion T1):
// a unit change keeps the BASE quantity constant; a typed
// amount derives the quantity at the line's rate.

test("unit change: 10 kg becomes 2 x 5kg Bag, base qty unchanged", () => {
  assert.equal(convertLineUnitQty(10, 1, 5), 2);
  // ...and back: 2 bags are 10 kg again.
  assert.equal(convertLineUnitQty(2, 5, 1), 10);
  // 100 kg -> 2 x 50kg Bori.
  assert.equal(convertLineUnitQty(100, 1, 50), 2);
  // Decimal base qty survives: 0.345 kg in 5kg bags rounds at 3dp.
  assert.equal(convertLineUnitQty(0.345, 1, 5), 0.069);
  // Same unit is identity.
  assert.equal(convertLineUnitQty(3, 1, 1), 3);
});

test("unit change: a corrupt factor leaves the quantity untouched", () => {
  assert.equal(convertLineUnitQty(10, 0, 5), 10);
  assert.equal(convertLineUnitQty(10, 1, 0), 10);
  assert.equal(convertLineUnitQty(10, Number.NaN, 5), 10);
  assert.equal(convertLineUnitQty(10, 1, -5), 10);
});

test("sell by amount: Rs 50 of sugar at Rs 145/kg is 0.345 kg", () => {
  assert.equal(qtyFromAmountPaisa(5000, 14500), 0.345);
  // Even divisions come out exact.
  assert.equal(qtyFromAmountPaisa(14500, 14500), 1);
  assert.equal(qtyFromAmountPaisa(7250, 14500), 0.5);
  // Pack rate: Rs 715 buys exactly one 5kg Bag at Rs 715.
  assert.equal(qtyFromAmountPaisa(71500, 71500), 1);
});

test("sell by amount: unusable amount or rate yields no quantity", () => {
  assert.equal(qtyFromAmountPaisa(0, 14500), null);
  assert.equal(qtyFromAmountPaisa(-500, 14500), null);
  assert.equal(qtyFromAmountPaisa(5000, 0), null);
  assert.equal(qtyFromAmountPaisa(Number.NaN, 14500), null);
  // An amount too small to buy 0.001 of the unit rounds to 0.
  assert.equal(qtyFromAmountPaisa(1, 14500), null);
});

test("bill order (188): the per-line salesperson is part of the merge identity", () => {
  const SP1 = "11111111-1111-4111-8111-111111111111";
  const SP2 = "22222222-2222-4222-8222-222222222222";
  const spLine = (key: string, qty: number, salespersonId: string | null): Line => ({
    key, productId: "sugar", unitId: null, qty, name: "sugar", salespersonId,
  });
  let bill: Line[] = [];
  // A line carrying SP1; a fresh scan (no SP) must NOT merge into
  // it — the new qty would be attributed to SP1.
  bill = addBillLine(bill, spLine("a", 1, SP1));
  bill = addBillLine(bill, spLine("b", 1, null));
  assert.deepEqual(keys(bill), ["a", "b"]);
  assert.deepEqual(qtys(bill), [1, 1]);
  // A scan under the same SP merges and moves to the bottom.
  bill = addBillLine(bill, spLine("c", 2, SP1));
  assert.deepEqual(keys(bill), ["b", "a"]);
  assert.deepEqual(qtys(bill), [1, 3]);
  // A different SP is its own line.
  bill = addBillLine(bill, spLine("d", 1, SP2));
  assert.deepEqual(keys(bill), ["b", "a", "d"]);
  // Lines with no salesperson field at all (old held bills) merge
  // exactly as before.
  bill = addBillLine(bill, line("e", "sugar", 1));
  assert.deepEqual(keys(bill), ["a", "d", "b"]);
  assert.deepEqual(qtys(bill), [3, 1, 2]);
});

test("bill order (190, Candela D13): separatePerScan never merges — every scan is its own line", () => {
  const SEP = { separatePerScan: true };
  let bill: Line[] = [];
  bill = addBillLine(bill, line("a", "sugar", 1), SEP);
  bill = addBillLine(bill, line("b", "coke", 1), SEP);
  // Sugar again: NO merge, NO move — a second sugar line at the bottom.
  bill = addBillLine(bill, line("c", "sugar", 2), SEP);
  assert.deepEqual(keys(bill), ["a", "b", "c"]);
  assert.deepEqual(qtys(bill), [1, 1, 2]);
  // A third sugar scan is a third line; earlier lines keep order.
  bill = addBillLine(bill, line("d", "sugar", 1), SEP);
  assert.deepEqual(keys(bill), ["a", "b", "c", "d"]);
  assert.deepEqual(qtys(bill), [1, 1, 2, 1]);
});

test("bill order (190, Candela D13): separatePerScan composes with unit + salesperson identity", () => {
  const SEP = { separatePerScan: true };
  const SP1 = "11111111-1111-4111-8111-111111111111";
  const spLine = (key: string, qty: number, salespersonId: string | null): Line => ({
    key, productId: "sugar", unitId: null, qty, name: "sugar", salespersonId,
  });
  let bill: Line[] = [];
  // Same product + same salesperson still separates when the
  // setting is ON (the merge identity is bypassed, not changed).
  bill = addBillLine(bill, spLine("a", 1, SP1), SEP);
  bill = addBillLine(bill, spLine("b", 1, SP1), SEP);
  assert.deepEqual(keys(bill), ["a", "b"]);
  assert.deepEqual(qtys(bill), [1, 1]);
  // With the setting OFF (default), the same two adds merge —
  // the pre-190 rule is untouched.
  let merged: Line[] = [];
  merged = addBillLine(merged, spLine("a", 1, SP1));
  merged = addBillLine(merged, spLine("b", 1, SP1));
  assert.deepEqual(keys(merged), ["a"]);
  assert.deepEqual(qtys(merged), [2]);
  // Explicit false behaves exactly like no options.
  let off: Line[] = [];
  off = addBillLine(off, line("a", "sugar", 1), { separatePerScan: false });
  off = addBillLine(off, line("b", "sugar", 1), { separatePerScan: false });
  assert.deepEqual(keys(off), ["a"]);
  assert.deepEqual(qtys(off), [2]);
});

// --- MultiSum (Candela/Safeshop counter, owner Dec 2 audit) ---
// For one product: combined qty (base units) + combined price
// across ALL its bill lines. Carton = 12 pieces in these tests.
const factor = (unitId: string | null) => (unitId === "carton" ? 12 : 1);

test("multiSum: pieces + carton of one product sum in base units", () => {
  const lines = [
    { productId: "oil", unitId: "carton", qty: 2 },
    { productId: "oil", unitId: null, qty: 5 },
    { productId: "rice", unitId: null, qty: 1 },
  ];
  const totals = [240_000, 55_000, 32_000];
  const ms = multiSumForProduct(lines, totals, "oil", factor);
  assert.equal(ms.lineCount, 2);
  assert.equal(ms.baseQty, 29); // 2×12 + 5
  assert.equal(ms.totalPaisa, 295_000);
});

test("multiSum: a single line reads as itself", () => {
  const ms = multiSumForProduct(
    [{ productId: "oil", unitId: "carton", qty: 3 }],
    [360_000],
    "oil",
    factor,
  );
  assert.deepEqual(ms, { lineCount: 1, baseQty: 36, totalPaisa: 360_000 });
});

test("multiSum: product not on the bill is all zeros", () => {
  const ms = multiSumForProduct(
    [{ productId: "rice", unitId: null, qty: 1 }],
    [32_000],
    "oil",
    factor,
  );
  assert.deepEqual(ms, { lineCount: 0, baseQty: 0, totalPaisa: 0 });
});

test("multiSum: fractional base qty rounds to 3dp; missing totals read 0", () => {
  const lines = [
    { productId: "sugar", unitId: null, qty: 0.345 },
    { productId: "sugar", unitId: null, qty: 0.345 },
  ];
  const ms = multiSumForProduct(lines, [5_003], "sugar", factor);
  assert.equal(ms.lineCount, 2);
  assert.equal(ms.baseQty, 0.69);
  assert.equal(ms.totalPaisa, 5_003);
});

test("multiSum: unknown unit id falls back to factor 1 via the caller", () => {
  const ms = multiSumForProduct(
    [{ productId: "oil", unitId: "mystery", qty: 4 }],
    [44_000],
    "oil",
    (unitId) => (unitId === "carton" ? 12 : 1),
  );
  assert.equal(ms.baseQty, 4);
});

test("same item wholesale phir retail: merge nahi, dono line apna mode (owner Dec 16)", () => {
  const base = { key: "a", productId: "p1", unitId: null, qty: 1, rateMode: "wholesale" as const };
  const two = addBillLine([base], { key: "b", productId: "p1", unitId: null, qty: 1, rateMode: "retail" as const });
  assert.equal(two.length, 2);
  assert.equal(two[0].rateMode, "wholesale");
  assert.equal(two[1].rateMode, "retail");
  const merged = addBillLine(two, { key: "c", productId: "p1", unitId: null, qty: 2, rateMode: "wholesale" as const });
  assert.equal(merged.length, 2);
  assert.equal(merged.find((l) => l.rateMode === "wholesale")?.qty, 3);
  assert.equal(merged.find((l) => l.rateMode === "retail")?.qty, 1);
});

test("wholesale typed phir retail same item: same price qty merge, diff price separate+warning, net exact", () => {
  const w = { ...line("w", "sugar", 1), rateMode: "wholesale" as const, unitPricePaisa: 80000 };
  // Retail same item Rs 1,000: duplicate line, net 800+1000=1800 exact.
  const r = { ...line("r", "sugar", 1), rateMode: "retail" as const, unitPricePaisa: 100000 };
  let bill = addBillLine([w], r);
  assert.equal(bill.length, 2);
  assert.equal(bill.reduce((a, l) => a + l.qty * (l.unitPricePaisa ?? 0), 0), 180000);
  assert.equal(duplicateRateLine([w], r)?.key, "w");
  // Retail price bhi Rs 800 ho to qty merge, ek line qty 2, net 1600.
  const rSame = { ...line("r2", "sugar", 1), rateMode: "retail" as const, unitPricePaisa: 80000 };
  bill = addBillLine([w], rSame);
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 2);
  assert.equal(bill[0].qty * (bill[0].unitPricePaisa ?? 0), 160000);
  assert.equal(duplicateRateLine([w], rSame), null);
});

test("05 CABLE dono taraf: retail 220-20=200 net, wholesale typed 200 — qty merge, duplicate nahi", () => {
  const retail = { ...line("r", "cable", 1), rateMode: "retail" as const, unitPricePaisa: 22000, netUnitPricePaisa: 20000 };
  const wholesale = { ...line("w", "cable", 1), rateMode: "wholesale" as const, unitPricePaisa: 20000, netUnitPricePaisa: 20000 };
  // Wholesale pehle, retail baad mein.
  let bill = addBillLine([wholesale], retail);
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 2);
  assert.equal(duplicateRateLine([wholesale], retail), null);
  // Retail pehle, wholesale baad mein.
  bill = addBillLine([retail], wholesale);
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 2);
  assert.equal(duplicateRateLine([retail], wholesale), null);
  // Net alag (wholesale 190) — separate line + warning, total exact.
  const w190 = { ...wholesale, key: "w2", unitPricePaisa: 19000, netUnitPricePaisa: 19000 };
  bill = addBillLine([retail], w190);
  assert.equal(bill.length, 2);
  assert.equal(duplicateRateLine([retail], w190)?.key, "r");
});

test("wholesale disc 0: retail 220 qty1 + wholesale typed 200 qty2 = ek line qty3 price200 DISC 0 net600 (owner Dec 16)", () => {
  const retail = { ...line("r", "cable", 1), rateMode: "retail" as const, unitPricePaisa: 22000, netUnitPricePaisa: 20000, priceOverridePaisa: null, discountPercent: 0 };
  const wholesale = { ...line("w", "cable", 2), rateMode: "wholesale" as const, unitPricePaisa: 20000, netUnitPricePaisa: 20000, priceOverridePaisa: 20000, discountPercent: 0 };
  const bill = addBillLine([retail], wholesale);
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 3);
  assert.equal(bill[0].rateMode, "wholesale");
  assert.equal(bill[0].unitPricePaisa, 20000);
  assert.equal(bill[0].priceOverridePaisa, 20000);
  // DISC 0: gross = net = 3 x 200 = Rs 600 exact, 220/60 nahi.
  assert.equal(bill[0].qty * (bill[0].unitPricePaisa ?? 0), 60000);
  assert.equal(bill[0].qty * (bill[0].netUnitPricePaisa ?? 0), 60000);
});

test("retail restore: wholesale typed 200 qty1 + retail 220 qty2 = ek line qty3 price220 disc60 net600", () => {
  const wholesale = { ...line("w", "cable", 1), rateMode: "wholesale" as const, unitPricePaisa: 20000, netUnitPricePaisa: 20000, priceOverridePaisa: 20000, discountPercent: 0 };
  const retail = { ...line("r", "cable", 2), rateMode: "retail" as const, unitPricePaisa: 22000, netUnitPricePaisa: 20000, priceOverridePaisa: null, discountPercent: 0 };
  const bill = addBillLine([wholesale], retail);
  assert.equal(bill.length, 1);
  assert.equal(bill[0].qty, 3);
  assert.equal(bill[0].rateMode, "retail");
  assert.equal(bill[0].unitPricePaisa, 22000);
  assert.equal(bill[0].priceOverridePaisa, null);
  // Default Discount restore: gross 660 − disc 60 = net 600 exact.
  assert.equal(bill[0].qty * (bill[0].unitPricePaisa ?? 0), 66000);
  assert.equal(bill[0].qty * (bill[0].netUnitPricePaisa ?? 0), 60000);
});

test("merge per mode: dono lines hon to wholesale add wholesale mein, retail DISC nahi barhta", () => {
  const retail = { ...line("r", "cable", 1), rateMode: "retail" as const, unitPricePaisa: 22000, netUnitPricePaisa: 20000, priceOverridePaisa: null, discountPercent: 0 };
  const wholesale = { ...line("w", "cable", 1), rateMode: "wholesale" as const, unitPricePaisa: 20000, netUnitPricePaisa: 20000, priceOverridePaisa: 20000, discountPercent: 0 };
  // Retail line pehle hai — purana findIndex usi mein merge kar
  // ke DISC 20 se 40 kar deta tha.
  let bill = addBillLine([retail, wholesale], { ...wholesale, key: "w2", qty: 1 });
  assert.equal(bill.length, 2);
  assert.equal(bill.find((l) => l.rateMode === "retail")?.qty, 1);
  assert.equal(bill.find((l) => l.rateMode === "wholesale")?.qty, 2);
  // Retail add bhi retail line mein hi.
  bill = addBillLine(bill, { ...retail, key: "r2", qty: 1 });
  assert.equal(bill.find((l) => l.rateMode === "retail")?.qty, 2);
  assert.equal(bill.find((l) => l.rateMode === "wholesale")?.qty, 2);
  // Net exact: retail 2x200 + wholesale 2x200 = Rs 800.
  assert.equal(
    bill.reduce((a, l) => a + l.qty * (l.netUnitPricePaisa ?? 0), 0),
    80000,
  );
});

test("qty text guard: 0.250 types fully, a 4th decimal is refused (Dec 30, owner video)", () => {
  // The exact keystroke sequence from the owner's video: the
  // field must accept every step of "0.250" and commit 0.25 —
  // never stick at 0.2.
  const steps = ["0", "0.", "0.2", "0.25", "0.250"];
  for (const s of steps) {
    assert.equal(isQtyTextAllowed(s, true), true, `step ${s}`);
    assert.equal(isQtyTextAllowed(s, false), true, `step ${s}`);
  }
  assert.equal(qtyFromText("0.250"), 0.25);
  assert.equal(qtyFromText("0.2"), 0.2);
  // Other fractional quantities the owner named.
  for (const s of ["0.5", "1.25", "2.500", ".25", "12", "0.001"]) {
    assert.equal(isQtyTextAllowed(s, false), true, s);
  }
  assert.equal(qtyFromText("2.500"), 2.5);
  assert.equal(qtyFromText("1.25"), 1.25);
  // A 4th decimal digit never enters — the quantity can never
  // be silently rounded into a different one downstream.
  assert.equal(isQtyTextAllowed("0.2505", false), false);
  assert.equal(isQtyTextAllowed("1.2345", true), false);
  // Garbage never enters either.
  assert.equal(isQtyTextAllowed("0.25a", false), false);
  assert.equal(isQtyTextAllowed("1,5", false), false);
  assert.equal(isQtyTextAllowed("1.2.3", false), false);
  // Negative (return lines) only where allowed.
  assert.equal(isQtyTextAllowed("-0.25", true), true);
  assert.equal(isQtyTextAllowed("-0.25", false), false);
  assert.equal(isQtyTextAllowed("-", true), true);
  // Half-typed shapes commit nothing yet.
  assert.equal(qtyFromText(""), null);
  assert.equal(qtyFromText("0."), 0);
});

test("qty typing simulation: every keystroke of 0.250 lands, line ends at 0.25 (Dec 30)", () => {
  // Mirror of the qty cells' commit rule (GridQtyInput /
  // LineQtyInput): guarded text stands as typed; a complete
  // positive number commits through updateBillLineQty.
  let lines = [line("a", "pista", 1)];
  let text = "";
  for (const ch of "0.250") {
    const next = text + ch;
    if (!isQtyTextAllowed(next, true)) continue;
    text = next;
    const n = qtyFromText(next);
    if (n !== null && n !== 0) {
      lines = updateBillLineQty(lines, "a", n);
    }
  }
  assert.equal(text, "0.250");
  assert.equal(lines[0].qty, 0.25);
  assert.equal(formatBillQty(lines[0].qty), "0.25");
});
