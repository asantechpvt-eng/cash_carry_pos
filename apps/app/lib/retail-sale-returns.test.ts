// Retail line return maths (Candela C5) — node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  computeManualReturn,
  computeSaleReturn,
  remainingReturnQty,
  validateManualReturnRequest,
  validateReturnRequest,
  type ReturnSaleInput,
} from "./retail-sale-returns.ts";

const baseInput = (): ReturnSaleInput => ({
  headerDiscountPaisa: 0,
  headerTaxPaisa: 0,
  taxInclusive: false,
  lines: [
    // Sugar: 2 kg @ Rs 150 = Rs 300 gross, no line discount.
    {
      id: "item-sugar",
      qty: 2,
      lineTotalPaisa: 30000,
      lineDiscountPaisa: 0,
      taxPaisa: 0,
      alreadyReturnedQty: 0,
    },
    // Rice: 1 kg @ Rs 380 = Rs 380 gross, Rs 20 line discount.
    {
      id: "item-rice",
      qty: 1,
      lineTotalPaisa: 36000,
      lineDiscountPaisa: 2000,
      taxPaisa: 0,
      alreadyReturnedQty: 0,
    },
  ],
});

test("full return of one line refunds its net (gross minus line discount)", () => {
  const r = computeSaleReturn(baseInput(), [
    { saleItemId: "item-rice", qty: 1 },
  ]);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].grossPaisa, 38000);
  assert.equal(r.lines[0].discountPaisa, 2000);
  assert.equal(r.lines[0].amountPaisa, 36000);
  assert.equal(r.totalPaisa, 36000);
});

test("partial return refunds the pro-rata share", () => {
  const r = computeSaleReturn(baseInput(), [
    { saleItemId: "item-sugar", qty: 1 },
  ]);
  assert.equal(r.lines[0].grossPaisa, 15000);
  assert.equal(r.lines[0].amountPaisa, 15000);
});

test("bill discount is shared pro-rata by line net (largest remainder sums exactly)", () => {
  const input = baseInput();
  // Header discount 8600 = Rs 66 bill pool + Rs 20 line discount.
  input.headerDiscountPaisa = 8600;
  const r = computeSaleReturn(input, [
    { saleItemId: "item-sugar", qty: 2 },
    { saleItemId: "item-rice", qty: 1 },
  ]);
  // Sugar pool share 3000, rice pool share 3600 — sums exactly to the pool.
  assert.equal(r.discountPaisa, 6600 + 2000);
  assert.equal(r.totalPaisa, 68000 - 8600);
});

test("full return of every line reconciles exactly to the bill total", () => {
  const input = baseInput();
  // Header discount 8600 = Rs 66 bill pool + Rs 20 line discount.
  input.headerDiscountPaisa = 8600;
  input.headerTaxPaisa = 5400;
  // Exclusive GST: rice line carries Rs 54 tax.
  input.lines[1].taxPaisa = 5400;
  const r = computeSaleReturn(input, [
    { saleItemId: "item-sugar", qty: 2 },
    { saleItemId: "item-rice", qty: 1 },
  ]);
  // subtotal 68000 - discount 8600 + tax 5400 = 64800.
  assert.equal(r.totalPaisa, 64800);
});

test("scheme (Default Discount) saving comes off its own line — refund is the net paid (owner Dec 6)", () => {
  // TAPAL JAR shape: Rs 450 line with a Rs 10 Default Discount —
  // the customer paid Rs 440. Header discount Rs 50 is ALL scheme
  // (Rs 10 on this line, Rs 40 on the others). Before the fix the
  // Rs 50 pooled pro-rata and this line refunded Rs 444.
  const input: ReturnSaleInput = {
    headerDiscountPaisa: 5000,
    headerTaxPaisa: 0,
    taxInclusive: false,
    lines: [
      { id: "mixture", qty: 1, lineTotalPaisa: 145000, lineDiscountPaisa: 0, schemeDiscountPaisa: 4000, taxPaisa: 0, alreadyReturnedQty: 0 },
      { id: "tapal-jar", qty: 1, lineTotalPaisa: 45000, lineDiscountPaisa: 0, schemeDiscountPaisa: 1000, taxPaisa: 0, alreadyReturnedQty: 0 },
      { id: "basmati", qty: 1, lineTotalPaisa: 185000, lineDiscountPaisa: 0, schemeDiscountPaisa: 0, taxPaisa: 0, alreadyReturnedQty: 0 },
    ],
  };
  const r = computeSaleReturn(input, [{ saleItemId: "tapal-jar", qty: 1 }]);
  assert.equal(r.lines[0].grossPaisa, 45000);
  assert.equal(r.lines[0].discountPaisa, 1000);
  assert.equal(r.lines[0].amountPaisa, 44000);
  // Full return of every line still reconciles to the bill total:
  // subtotal 375000 − discount 5000 = 370000.
  const all = computeSaleReturn(input, [
    { saleItemId: "mixture", qty: 1 },
    { saleItemId: "tapal-jar", qty: 1 },
    { saleItemId: "basmati", qty: 1 },
  ]);
  assert.equal(all.totalPaisa, 370000);
  assert.equal(all.discountPaisa, 5000);
});

test("scheme + manual + bill discount stack on one line exactly", () => {
  // Line: gross 100000, manual 5000 (line_total 95000), scheme
  // 10000. Header discount = manual 5000 + scheme 10000 + bill
  // pool 9000 = 24000. Single line → it takes the whole pool.
  // Paid = 100000 − 24000 = 76000.
  const input: ReturnSaleInput = {
    headerDiscountPaisa: 24000,
    headerTaxPaisa: 0,
    taxInclusive: false,
    lines: [
      { id: "only", qty: 2, lineTotalPaisa: 95000, lineDiscountPaisa: 5000, schemeDiscountPaisa: 10000, taxPaisa: 0, alreadyReturnedQty: 0 },
    ],
  };
  const half = computeSaleReturn(input, [{ saleItemId: "only", qty: 1 }]);
  assert.equal(half.lines[0].grossPaisa, 50000);
  assert.equal(half.lines[0].discountPaisa, 12000);
  assert.equal(half.lines[0].amountPaisa, 38000);
  const full = computeSaleReturn(input, [{ saleItemId: "only", qty: 2 }]);
  assert.equal(full.totalPaisa, 76000);
});

test("absent schemeDiscountPaisa (pre-194 sales) keeps the old maths", () => {
  const r = computeSaleReturn(baseInput(), [
    { saleItemId: "item-rice", qty: 1 },
  ]);
  assert.equal(r.lines[0].amountPaisa, 36000);
});

test("inclusive GST adds no tax back — the refund is the inclusive amount", () => {
  const input = baseInput();
  input.taxInclusive = true;
  input.lines[1].taxPaisa = 5400;
  const r = computeSaleReturn(input, [
    { saleItemId: "item-rice", qty: 1 },
  ]);
  assert.equal(r.lines[0].taxPaisa, 0);
  assert.equal(r.lines[0].amountPaisa, 36000);
});

test("exclusive GST returns the tax share on a partial return", () => {
  const input = baseInput();
  input.lines[0].taxPaisa = 2700; // Rs 27 on the sugar line
  const r = computeSaleReturn(input, [
    { saleItemId: "item-sugar", qty: 1 },
  ]);
  assert.equal(r.lines[0].taxPaisa, 1350);
  assert.equal(r.lines[0].amountPaisa, 15000 + 1350);
});

test("validation: empty request, unknown line, zero qty, over-return", () => {
  const input = baseInput();
  assert.match(
    validateReturnRequest(input, []) ?? "",
    /at least one line/,
  );
  assert.match(
    validateReturnRequest(input, [{ saleItemId: "nope", qty: 1 }]) ?? "",
    /does not belong/,
  );
  assert.match(
    validateReturnRequest(input, [{ saleItemId: "item-sugar", qty: 0 }]) ?? "",
    /more than 0/,
  );
  assert.match(
    validateReturnRequest(input, [{ saleItemId: "item-sugar", qty: 3 }]) ?? "",
    /more than what is left/,
  );
  const returned = baseInput();
  returned.lines[0].alreadyReturnedQty = 1.5;
  assert.equal(
    validateReturnRequest(returned, [{ saleItemId: "item-sugar", qty: 0.5 }]),
    null,
  );
  assert.match(
    validateReturnRequest(returned, [{ saleItemId: "item-sugar", qty: 0.6 }]) ??
      "",
    /more than what is left/,
  );
  assert.match(
    validateReturnRequest(input, [
      { saleItemId: "item-sugar", qty: 1 },
      { saleItemId: "item-sugar", qty: 1 },
    ]) ?? "",
    /only once/,
  );
});

test("remainingReturnQty never goes negative on over-returned data", () => {
  assert.equal(
    remainingReturnQty({
      id: "x",
      qty: 1,
      lineTotalPaisa: 100,
      lineDiscountPaisa: 0,
      taxPaisa: 0,
      alreadyReturnedQty: 2,
    }),
    0,
  );
});

// ---------------------------------------------------------------------------
// DoE money train A (C5 over-refund): the bill discount is computed
// on the DISCOUNTABLE base only, so the return pool must allocate
// across discountable lines only. The old all-lines allocation
// over-refunded a discounted line and under-refunded the
// Not-For-Discount line.
// ---------------------------------------------------------------------------

/** The reported bill: 10 units @ Rs 150 (discountable) + 5 units @
 *  Rs 130 (Not For Discount), 10% bill discount on the discountable
 *  gross = Rs 150. The customer paid Rs 135.00 per unit of the
 *  discounted line — and the old code refunded Rs 139.53 for it. */
const overRefundInput = (): ReturnSaleInput => ({
  headerDiscountPaisa: 15000,
  headerTaxPaisa: 0,
  taxInclusive: false,
  lines: [
    {
      id: "item-discountable",
      qty: 10,
      lineTotalPaisa: 150000,
      lineDiscountPaisa: 0,
      taxPaisa: 0,
      alreadyReturnedQty: 0,
      discountable: true,
    },
    {
      id: "item-not-for-discount",
      qty: 5,
      lineTotalPaisa: 65000,
      lineDiscountPaisa: 0,
      taxPaisa: 0,
      alreadyReturnedQty: 0,
      discountable: false,
    },
  ],
});

test("C5 over-refund: a discounted line's partial return refunds exactly what was paid per unit", () => {
  const r = computeSaleReturn(overRefundInput(), [
    { saleItemId: "item-discountable", qty: 1 },
  ]);
  // Paid per unit: (150000 − 15000) / 10 = 13500. The old all-lines
  // allocation refunded 13953 here.
  assert.equal(r.lines[0].grossPaisa, 15000);
  assert.equal(r.lines[0].discountPaisa, 1500);
  assert.equal(r.lines[0].amountPaisa, 13500);
  assert.equal(r.totalPaisa, 13500);
});

test("C5 over-refund: a Not-For-Discount line's return carries no bill discount at all", () => {
  const r = computeSaleReturn(overRefundInput(), [
    { saleItemId: "item-not-for-discount", qty: 1 },
  ]);
  assert.equal(r.lines[0].grossPaisa, 13000);
  assert.equal(r.lines[0].discountPaisa, 0);
  assert.equal(r.lines[0].amountPaisa, 13000);
});

test("C5 over-refund: a full return of every line nets to exactly the paid total", () => {
  const r = computeSaleReturn(overRefundInput(), [
    { saleItemId: "item-discountable", qty: 10 },
    { saleItemId: "item-not-for-discount", qty: 5 },
  ]);
  // Paid total: (150000 + 65000) − 15000 = 200000.
  assert.equal(r.discountPaisa, 15000);
  assert.equal(r.totalPaisa, 200000);
  // The whole pool lands on the discountable line alone.
  const disc = r.lines.find((l) => l.saleItemId === "item-discountable");
  const nfd = r.lines.find((l) => l.saleItemId === "item-not-for-discount");
  assert.equal(disc?.discountPaisa, 15000);
  assert.equal(disc?.amountPaisa, 135000);
  assert.equal(nfd?.discountPaisa, 0);
  assert.equal(nfd?.amountPaisa, 65000);
});

test("C5 over-refund: a partial return of the discounted line keeps the rest reconcilable", () => {
  const input = overRefundInput();
  const first = computeSaleReturn(input, [
    { saleItemId: "item-discountable", qty: 4 },
  ]);
  assert.equal(first.totalPaisa, 4 * 13500);
  // The remaining 6 units + the other line still return exactly
  // what is left of the paid total.
  input.lines[0].alreadyReturnedQty = 4;
  const rest = computeSaleReturn(input, [
    { saleItemId: "item-discountable", qty: 6 },
    { saleItemId: "item-not-for-discount", qty: 5 },
  ]);
  assert.equal(rest.totalPaisa, 200000 - 4 * 13500);
});

// The loyalty redemption inside the header discount is a
// WHOLE-BILL discount (capped by the amount due on all lines), so
// it allocates across ALL lines — unlike the bill pool, which
// allocates across discountable lines only.
test("C5 loyalty split: a redemption allocates across all lines, the bill pool across discountable only", () => {
  const input = overRefundInput();
  // Redeem Rs 215 of points on the same bill: header discount
  // 15000 bill + 21500 loyalty = 36500; paid total 178500.
  input.headerDiscountPaisa = 36500;
  input.loyaltyRedeemPaisa = 21500;
  // Discountable line: bill share 15000 + loyalty share 15000
  // (21500 × 150000/215000) → paid 12000/unit.
  const a = computeSaleReturn(input, [
    { saleItemId: "item-discountable", qty: 1 },
  ]);
  assert.equal(a.lines[0].discountPaisa, 1500 + 1500);
  assert.equal(a.lines[0].amountPaisa, 12000);
  // Not-For-Discount line: no bill share, loyalty share 6500
  // (21500 × 65000/215000) → paid 11700/unit.
  const b = computeSaleReturn(input, [
    { saleItemId: "item-not-for-discount", qty: 1 },
  ]);
  assert.equal(b.lines[0].discountPaisa, 1300);
  assert.equal(b.lines[0].amountPaisa, 11700);
  // Full return still nets to exactly the paid total.
  const full = computeSaleReturn(input, [
    { saleItemId: "item-discountable", qty: 10 },
    { saleItemId: "item-not-for-discount", qty: 5 },
  ]);
  assert.equal(full.totalPaisa, 178500);
});

test("C5 loyalty split: a redemption on an all-Not-For-Discount bill is not lost", () => {
  const input: ReturnSaleInput = {
    headerDiscountPaisa: 15000,
    headerTaxPaisa: 0,
    taxInclusive: false,
    loyaltyRedeemPaisa: 15000,
    lines: [
      {
        id: "item-a",
        qty: 10,
        lineTotalPaisa: 100000,
        lineDiscountPaisa: 0,
        taxPaisa: 0,
        alreadyReturnedQty: 0,
        discountable: false,
      },
      {
        id: "item-b",
        qty: 5,
        lineTotalPaisa: 50000,
        lineDiscountPaisa: 0,
        taxPaisa: 0,
        alreadyReturnedQty: 0,
        discountable: false,
      },
    ],
  };
  // Paid per unit of A: (100000 − 10000) / 10 = 9000.
  const a = computeSaleReturn(input, [{ saleItemId: "item-a", qty: 1 }]);
  assert.equal(a.lines[0].discountPaisa, 1000);
  assert.equal(a.lines[0].amountPaisa, 9000);
  const full = computeSaleReturn(input, [
    { saleItemId: "item-a", qty: 10 },
    { saleItemId: "item-b", qty: 5 },
  ]);
  assert.equal(full.totalPaisa, 135000);
});

// ----------------------------------------------------------------------------
// (192) Manual (bill-less) returns — owner order Dec 2, 2026.
// ----------------------------------------------------------------------------

test("manual return: amount is qty x rate, total is the sum", () => {
  const out = computeManualReturn([
    { productId: "p1", qty: 2, ratePaisa: 15000 },
    { productId: "p2", unitId: "u1", qty: 1, ratePaisa: 38000 },
  ]);
  assert.equal(out.lines[0].amountPaisa, 30000);
  assert.equal(out.lines[0].unitId, null);
  assert.equal(out.lines[1].amountPaisa, 38000);
  assert.equal(out.lines[1].unitId, "u1");
  assert.equal(out.totalPaisa, 68000);
  assert.equal(out.grossPaisa, 68000);
  assert.equal(out.discountPaisa, 0);
  assert.equal(out.taxPaisa, 0);
});

test("manual return: decimal qty rounds to the nearest paisa", () => {
  // 0.345 kg @ Rs 145/kg = Rs 50.025 -> 5003 paisa (round half up
  // via Math.round on 5002.5).
  const out = computeManualReturn([{ productId: "p1", qty: 0.345, ratePaisa: 14500 }]);
  assert.equal(out.lines[0].amountPaisa, 5003);
  assert.equal(out.totalPaisa, 5003);
});

test("manual return: validation gates", () => {
  assert.equal(validateManualReturnRequest([]), "Add at least one item to return");
  assert.equal(
    validateManualReturnRequest([{ productId: "", qty: 1, ratePaisa: 100 }]),
    "Each returned item needs a product",
  );
  assert.equal(
    validateManualReturnRequest([{ productId: "p1", qty: 0, ratePaisa: 100 }]),
    "Return quantity must be more than 0",
  );
  assert.equal(
    validateManualReturnRequest([{ productId: "p1", qty: -1, ratePaisa: 100 }]),
    "Return quantity must be more than 0",
  );
  assert.equal(
    validateManualReturnRequest([{ productId: "p1", qty: 1, ratePaisa: -5 }]),
    "Return rate cannot be less than 0",
  );
  // Same product + same unit twice is refused; same product in
  // two different units is fine.
  assert.equal(
    validateManualReturnRequest([
      { productId: "p1", qty: 1, ratePaisa: 100 },
      { productId: "p1", qty: 2, ratePaisa: 100 },
    ]),
    "Each item can be returned only once per return — combine its quantity",
  );
  assert.equal(
    validateManualReturnRequest([
      { productId: "p1", qty: 1, ratePaisa: 100 },
      { productId: "p1", unitId: "u1", qty: 2, ratePaisa: 1100 },
    ]),
    null,
  );
  // A zero rate is shape-valid (the store refuses a zero TOTAL).
  assert.equal(
    validateManualReturnRequest([{ productId: "p1", qty: 1, ratePaisa: 0 }]),
    null,
  );
});

// (Dec 3, owner order) A typed negative-qty line carries its
// Dis%: the refund is the discounted value, and the header
// figures (gross / discount) split the same way a sale's do.
test("manual return: a line discount percent comes off the gross", () => {
  const out = computeManualReturn([
    { productId: "p1", qty: 2, ratePaisa: 10000, discountPercent: 10 },
    { productId: "p2", qty: 1, ratePaisa: 38000 },
  ]);
  assert.equal(out.lines[0].grossPaisa, 20000);
  assert.equal(out.lines[0].discountPaisa, 2000);
  assert.equal(out.lines[0].amountPaisa, 18000);
  assert.equal(out.lines[1].discountPaisa, 0);
  assert.equal(out.grossPaisa, 58000);
  assert.equal(out.discountPaisa, 2000);
  assert.equal(out.totalPaisa, 56000);
});

test("manual return: discount percent validation", () => {
  assert.equal(
    validateManualReturnRequest([
      { productId: "p1", qty: 1, ratePaisa: 100, discountPercent: 101 },
    ]),
    "Return discount percent must be between 0 and 100",
  );
  assert.equal(
    validateManualReturnRequest([
      { productId: "p1", qty: 1, ratePaisa: 100, discountPercent: -5 },
    ]),
    "Return discount percent must be between 0 and 100",
  );
  assert.equal(
    validateManualReturnRequest([
      { productId: "p1", qty: 1, ratePaisa: 100, discountPercent: 25 },
    ]),
    null,
  );
});
