// Retail checkout maths (Xona parity, Nov 2026) — node --test.
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyDenominationChip,
  applyExactChip,
  CHECKOUT_RECEIVED_CHIPS_RUPEES,
  computeCheckoutBillPaisa,
  computeCheckoutLinePaisa,
  computeGiveChangePaisa,
  computePartialRemainderPaisa,
  discountPercentFromUnitDiscountPaisa,
  formatDiscountPercent,
  manualDiscountPercentFromTotal,
  totalDiscountPercent,
  estimateCheckoutProfitPaisa,
  checkoutProfitItems,
  isExactChargeMethod,
  isValidCheckoutSaleDate,
  parseLineDiscountPercent,
  unitDiscountPaisaForLine,
  parseReceiptAdjustmentPaisa,
  parseLinePricePaisa,
  resolveCreditCashSplit,
  validateCheckoutCompletion,
} from "./retail-checkout.ts";

const rupeesToPaisa = (v: unknown): number | null => {
  if (typeof v !== "string") return null;
  const n = Number(v.trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};

test("per-line Dis%: discount is a percent of the line gross, clamped to the gross", () => {
  // RICE-5KG at Rs 2560 × 2 = Rs 5120 gross; 10% off = Rs 512.
  assert.deepEqual(
    computeCheckoutLinePaisa({ unitPricePaisa: 256000, qty: 2, discountPercent: 10 }),
    { grossPaisa: 512000, discountPaisa: 51200, totalPaisa: 460800 },
  );
  assert.deepEqual(
    computeCheckoutLinePaisa({ unitPricePaisa: 256000, qty: 1 }),
    { grossPaisa: 256000, discountPaisa: 0, totalPaisa: 256000 },
  );
  // 100% off zeroes the line; over 100% clamps at the gross.
  assert.equal(
    computeCheckoutLinePaisa({ unitPricePaisa: 10000, qty: 1, discountPercent: 100 }).totalPaisa,
    0,
  );
  assert.equal(
    computeCheckoutLinePaisa({ unitPricePaisa: 10000, qty: 1, discountPercent: 150 }).discountPaisa,
    10000,
  );
  // Fractional quantities round to the nearest paisa.
  assert.deepEqual(
    computeCheckoutLinePaisa({ unitPricePaisa: 333, qty: 0.5, discountPercent: 0 }),
    { grossPaisa: 167, discountPaisa: 0, totalPaisa: 167 },
  );
});

test("parseLineDiscountPercent: empty/garbage is null, numbers clamp 0–100", () => {
  assert.equal(parseLineDiscountPercent(""), null);
  assert.equal(parseLineDiscountPercent("  "), null);
  assert.equal(parseLineDiscountPercent("abc"), null);
  assert.equal(parseLineDiscountPercent("-5"), null);
  assert.equal(parseLineDiscountPercent("10"), 10);
  assert.equal(parseLineDiscountPercent("12.5"), 12.5);
  assert.equal(parseLineDiscountPercent("250"), 100);
});

test("parseLinePricePaisa: rupees to paisa, empty/garbage/negative is null", () => {
  assert.equal(parseLinePricePaisa("", rupeesToPaisa), null);
  assert.equal(parseLinePricePaisa("abc", rupeesToPaisa), null);
  assert.equal(parseLinePricePaisa("-5", rupeesToPaisa), null);
  assert.equal(parseLinePricePaisa("2560", rupeesToPaisa), 256000);
  assert.equal(parseLinePricePaisa("2560.50", rupeesToPaisa), 256050);
});

test("bill maths: subtotal is the sum of grosses, line discounts join the bill discount", () => {
  const bill = computeCheckoutBillPaisa({
    lines: [
      { unitPricePaisa: 256000, qty: 1, discountPercent: 10 },
      { unitPricePaisa: 100000, qty: 2 },
    ],
    billDiscountPaisa: 5000,
  });
  // Grosses 256000 + 200000 = 456000; line discount 25600; bill discount 5000.
  assert.equal(bill.subtotalPaisa, 456000);
  assert.equal(bill.lineDiscountPaisa, 25600);
  assert.equal(bill.totalDiscountPaisa, 30600);
  assert.equal(bill.totalPaisa, 425400);
});

test("bill maths: discounts can never make the bill negative", () => {
  const bill = computeCheckoutBillPaisa({
    lines: [{ unitPricePaisa: 10000, qty: 1, discountPercent: 50 }],
    billDiscountPaisa: 999999,
  });
  assert.equal(bill.totalDiscountPaisa, 10000);
  assert.equal(bill.totalPaisa, 0);
});

test("Exact chip sets received to the total; denomination chips ADD", () => {
  assert.equal(applyExactChip(256000), 256000);
  assert.equal(applyExactChip(0), 0);
  // Start at the total, tap 500 → 2560 + 500; tap 500 again → +500 more.
  let received = applyExactChip(256000);
  received = applyDenominationChip(received, 50000);
  assert.equal(received, 306000);
  received = applyDenominationChip(received, 50000);
  assert.equal(received, 356000);
  // A zero or negative denomination adds nothing.
  assert.equal(applyDenominationChip(1000, 0), 1000);
  assert.equal(applyDenominationChip(1000, -50), 1000);
  // The chip set is Xona's: 10, 20, 50, 100, 500, 1000, 5000.
  assert.deepEqual([...CHECKOUT_RECEIVED_CHIPS_RUPEES], [10, 20, 50, 100, 500, 1000, 5000]);
});

test("Change is max(0, received − total); partial remainder is max(0, total − received)", () => {
  assert.equal(computeGiveChangePaisa(300000, 256000), 44000);
  assert.equal(computeGiveChangePaisa(256000, 256000), 0);
  assert.equal(computeGiveChangePaisa(100000, 256000), 0);
  assert.equal(computePartialRemainderPaisa(256000, 100000), 156000);
  assert.equal(computePartialRemainderPaisa(256000, 256000), 0);
  assert.equal(computePartialRemainderPaisa(256000, 300000), 0);
});

test("sale date: real YYYY-MM-DD, today or past, never the future", () => {
  assert.equal(isValidCheckoutSaleDate("2026-11-09", "2026-11-09"), true);
  assert.equal(isValidCheckoutSaleDate("2026-11-08", "2026-11-09"), true);
  assert.equal(isValidCheckoutSaleDate("2026-11-10", "2026-11-09"), false);
  assert.equal(isValidCheckoutSaleDate("2026-02-30", "2026-11-09"), false);
  assert.equal(isValidCheckoutSaleDate("09/11/2026", "2026-11-09"), false);
  assert.equal(isValidCheckoutSaleDate("", "2026-11-09"), false);
});

test("exact-charge methods: card, wallets, bank transfer, COD — cash is not", () => {
  for (const m of ["card", "jazzcash", "easypaisa", "bank_transfer", "cash_on_delivery"]) {
    assert.equal(isExactChargeMethod(m), true, m);
  }
  assert.equal(isExactChargeMethod("cash"), false);
  assert.equal(isExactChargeMethod("credit"), false);
});

test("completion: PAID cash needs received >= total", () => {
  const base = { hasLines: true, totalPaisa: 256000, method: "cash", paymentStatus: "paid" as const, hasCustomer: false, busy: false };
  assert.deepEqual(
    validateCheckoutCompletion({ ...base, receivedPaisa: 256000 }),
    { ok: true, creditPaisa: 0, givenPaisa: 256000 },
  );
  assert.deepEqual(
    validateCheckoutCompletion({ ...base, receivedPaisa: 300000 }),
    { ok: true, creditPaisa: 0, givenPaisa: 300000 },
  );
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: 100000 }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: null }).ok, false);
});

test("completion: PAID exact-charge methods need no received amount", () => {
  for (const method of ["card", "bank_transfer", "cash_on_delivery", "jazzcash"]) {
    assert.deepEqual(
      validateCheckoutCompletion({ hasLines: true, totalPaisa: 256000, method, paymentStatus: "paid", hasCustomer: false, receivedPaisa: null, busy: false }),
      { ok: true, creditPaisa: 0, givenPaisa: 256000 },
      method,
    );
  }
});

test("completion: UNPAID needs a customer and credits the whole total", () => {
  assert.deepEqual(
    validateCheckoutCompletion({ hasLines: true, totalPaisa: 256000, method: "cash", paymentStatus: "unpaid", hasCustomer: true, receivedPaisa: null, busy: false }),
    { ok: true, creditPaisa: 256000, givenPaisa: 0 },
  );
  assert.equal(
    validateCheckoutCompletion({ hasLines: true, totalPaisa: 256000, method: "cash", paymentStatus: "unpaid", hasCustomer: false, receivedPaisa: null, busy: false }).ok,
    false,
  );
});

test("completion: PARTIAL PAID is cash-only, needs a customer and 0 < received < total", () => {
  const base = { hasLines: true, totalPaisa: 256000, method: "cash", paymentStatus: "partial" as const, hasCustomer: true, busy: false };
  assert.deepEqual(
    validateCheckoutCompletion({ ...base, receivedPaisa: 100000 }),
    { ok: true, creditPaisa: 156000, givenPaisa: 100000 },
  );
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: 0 }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: null }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: 256000 }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, receivedPaisa: 300000 }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, hasCustomer: false, receivedPaisa: 100000 }).ok, false);
  assert.equal(validateCheckoutCompletion({ ...base, method: "card", receivedPaisa: 100000 }).ok, false);
});

test("completion: empty bill and busy are rejected", () => {
  assert.equal(
    validateCheckoutCompletion({ hasLines: false, totalPaisa: 0, method: "cash", paymentStatus: "paid", hasCustomer: false, receivedPaisa: 0, busy: false }).ok,
    false,
  );
  assert.equal(
    validateCheckoutCompletion({ hasLines: true, totalPaisa: 1000, method: "cash", paymentStatus: "paid", hasCustomer: false, receivedPaisa: 1000, busy: true }).ok,
    false,
  );
});

test("Show Profit: total minus lines at current cost (base qty × cost)", () => {
  // 5 kg rice sold at Rs 2560/kg = Rs 12800; cost Rs 2500/kg × 5 = Rs 12500 → Rs 300 profit.
  const lines = [{ qty: 5, factorToBase: 1, costPaisa: 250000 }];
  assert.deepEqual(checkoutProfitItems(lines), [{ base_qty: 5, cost_paisa: 250000 }]);
  assert.equal(estimateCheckoutProfitPaisa(1280000, lines), 30000);
  // A carton (×12) at cost: base qty is qty × factor.
  assert.deepEqual(
    checkoutProfitItems([{ qty: 2, factorToBase: 12, costPaisa: 10000 }]),
    [{ base_qty: 24, cost_paisa: 10000 }],
  );
  // A loss is a negative profit, not clamped to zero.
  assert.equal(estimateCheckoutProfitPaisa(10000, [{ qty: 1, factorToBase: 1, costPaisa: 20000 }]), -10000);
});

test("parseReceiptAdjustmentPaisa (173, Candela C5): empty is 0, signed rupees parse, garbage is null", () => {
  assert.equal(parseReceiptAdjustmentPaisa(""), 0);
  assert.equal(parseReceiptAdjustmentPaisa("   "), 0);
  assert.equal(parseReceiptAdjustmentPaisa("25"), 2500);
  assert.equal(parseReceiptAdjustmentPaisa("-50"), -5000);
  assert.equal(parseReceiptAdjustmentPaisa("12.50"), 1250);
  assert.equal(parseReceiptAdjustmentPaisa("-0.25"), -25);
  assert.equal(parseReceiptAdjustmentPaisa("abc"), null);
  assert.equal(parseReceiptAdjustmentPaisa("12.345"), null);
  assert.equal(parseReceiptAdjustmentPaisa("1,000"), null);
});

// Checkout modal fit (owner report, Nov 22 2026): the modal ran
// past 768px and Complete sat below the fold. The panel is a
// capped flex column — header + footer pinned, ONLY the middle
// scrolls — so Complete is always visible at 1366×768 with no
// page scroll. No field or step may be hidden to achieve it.
import { readFileSync as __readFileSync } from "node:fs";
test("checkout modal fit: capped flex column, pinned footer, all fields present", () => {
  const modal = __readFileSync(
    new URL("../app/retail/counter/CheckoutModal.tsx", import.meta.url),
    "utf8",
  );
  // The panel caps its own height and lays out as a column.
  assert.match(modal, /max-h-\[calc\(100vh-2rem\)\]/);
  assert.match(modal, /flex max-h-\[calc\(100vh-2rem\)\] w-\[min\(950px,94vw\)\] flex-col overflow-hidden/);
  // The overlay never scrolls; only the middle section does.
  assert.ok(!modal.includes("overflow-y-auto bg-black/60"), "overlay must not scroll");
  assert.match(modal, /min-h-0 flex-1 overflow-y-auto/);
  // Header + footer are pinned (shrink-0); the footer carries a
  // top border so it reads as a footer, not more content.
  assert.match(modal, /Header — pinned/);
  assert.match(modal, /Footer — pinned/);
  assert.match(modal, /mt-3 flex shrink-0 gap-3 border-t border-line pt-3/);
  // Complete is the footer's primary action.
  assert.match(modal, /Complete Sale - F8/);
  assert.match(modal, /Complete Split Payment - F8/);
  // Every field/step stays present and usable.
  for (const label of [
    "Customer",
    "Payment Method",
    "Sale Date",
    "Sales Person",
    "Total Amount",
    "Overall Discount",
    "Receipt Adjustment (Rs)",
    "Cash",
    "Change",
    "Note",
    "Show Profit",
  ]) {
    assert.ok(modal.includes(label), `checkout must still show ${label}`);
  }
});

// ---------------------------------------------------------------------------
// U.Dist typeable (Dec 1, Candela completion T3): the per-unit
// discount amount the cashier types becomes the line's
// discountPercent through discountPercentFromUnitDiscountPaisa —
// the SAME percent maths the Dis% cell and the server recompute
// use. unitDiscountPaisaForLine is the display direction.
// ---------------------------------------------------------------------------

test("U.Dist: Rs 5 per unit on 10 × Rs 100 = Rs 50 line discount, 5%", () => {
  const percent = discountPercentFromUnitDiscountPaisa({
    unitDiscountPaisa: 500,
    unitPricePaisa: 10000,
    qty: 10,
  });
  assert.equal(percent, 5);
  const line = computeCheckoutLinePaisa({
    unitPricePaisa: 10000,
    qty: 10,
    discountPercent: percent,
  });
  assert.equal(line.discountPaisa, 5000);
  assert.equal(line.totalPaisa, 95000);
});

test("U.Dist: the percent rescales with qty (U.Dist stays per-unit)", () => {
  // Same Rs 5 per unit, qty 4: the percent is still 5% (Rs 20
  // total), NOT the Rs 50 from qty 10 spread again.
  const percent = discountPercentFromUnitDiscountPaisa({
    unitDiscountPaisa: 500,
    unitPricePaisa: 10000,
    qty: 4,
  });
  assert.equal(percent, 5);
  assert.equal(
    computeCheckoutLinePaisa({ unitPricePaisa: 10000, qty: 4, discountPercent: percent })
      .discountPaisa,
    2000,
  );
});

test("U.Dist: zero and invalid clear; over-gross clamps to 100%", () => {
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: 0, unitPricePaisa: 10000, qty: 3 }),
    0,
  );
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: -100, unitPricePaisa: 10000, qty: 3 }),
    0,
  );
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: Number.NaN, unitPricePaisa: 10000, qty: 3 }),
    0,
  );
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: 20000, unitPricePaisa: 10000, qty: 1 }),
    100,
  );
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: 500, unitPricePaisa: 0, qty: 3 }),
    0,
  );
  assert.equal(
    discountPercentFromUnitDiscountPaisa({ unitDiscountPaisa: 500, unitPricePaisa: 10000, qty: 0 }),
    0,
  );
});

test("U.Dist: round trip — typed amount reads back from the computed discount", () => {
  // Rs 2.50 per unit on 3 × Rs 1,000: percent 0.25%, discount
  // Rs 7.50, and the display value comes back Rs 2.50.
  const percent = discountPercentFromUnitDiscountPaisa({
    unitDiscountPaisa: 250,
    unitPricePaisa: 100000,
    qty: 3,
  });
  assert.equal(percent, 0.25);
  const line = computeCheckoutLinePaisa({
    unitPricePaisa: 100000,
    qty: 3,
    discountPercent: percent,
  });
  assert.equal(line.discountPaisa, 750);
  assert.equal(
    unitDiscountPaisaForLine({
      unitPricePaisa: 100000,
      qty: 3,
      discountPercent: percent,
    }),
    250,
  );
});

test("U.Dist display: no discount / no qty reads 0 (cell shows placeholder)", () => {
  assert.equal(
    unitDiscountPaisaForLine({ unitPricePaisa: 10000, qty: 5 }),
    0,
  );
  assert.equal(
    unitDiscountPaisaForLine({ unitPricePaisa: 10000, qty: 0, discountPercent: 5 }),
    0,
  );
  // Fractional qty (0.345 kg at Rs 145, 20% off): the discount
  // spreads over the quantity.
  const line = computeCheckoutLinePaisa({
    unitPricePaisa: 14500,
    qty: 0.345,
    discountPercent: 20,
  });
  assert.equal(
    unitDiscountPaisaForLine({
      unitPricePaisa: 14500,
      qty: 0.345,
      discountPercent: 20,
    }),
    line.discountPaisa / 0.345,
  );
});

// (Dec 3, owner order) Negative-qty return lines run the same
// line maths: the total is negative, and a Dis% shrinks the
// refund exactly as it shrank the sale.
test("per-line maths: a negative qty is a return line (Dec 3)", () => {
  const plain = computeCheckoutLinePaisa({ unitPricePaisa: 20000, qty: -1 });
  assert.equal(plain.grossPaisa, -20000);
  assert.ok(plain.discountPaisa === 0);
  assert.equal(plain.totalPaisa, -20000);
  // 10% off a -2 x Rs 100 line: gross -Rs 200, discount -Rs 20,
  // total -Rs 180 — the customer gets back the discounted value.
  assert.deepEqual(
    computeCheckoutLinePaisa({ unitPricePaisa: 10000, qty: -2, discountPercent: 10 }),
    { grossPaisa: -20000, discountPaisa: -2000, totalPaisa: -18000 },
  );
  // A mixed bill nets: +1 x Rs 380 sale, -1 x Rs 150 return.
  const sale = computeCheckoutLinePaisa({ unitPricePaisa: 38000, qty: 1 });
  const ret = computeCheckoutLinePaisa({ unitPricePaisa: 15000, qty: -1 });
  assert.equal(sale.totalPaisa + ret.totalPaisa, 23000);
});

// (Owner Dec 10, 2026) Credit order + Cash Paid typed = split:
// cash part in the drawer, remainder on the khata.
test("credit cash split: typed Cash Paid splits cash / credit (Dec 10)", () => {
  // Nothing typed — full credit order, as before.
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: null }),
    { kind: "credit", cashPaisa: 0, creditPaisa: 100000 },
  );
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: 0 }),
    { kind: "credit", cashPaisa: 0, creditPaisa: 100000 },
  );
  // Rs 400 cash on a Rs 1,000 credit order — Rs 400 cash,
  // Rs 600 on the khata.
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: 40000 }),
    { kind: "split", cashPaisa: 40000, creditPaisa: 60000 },
  );
  // One paisa short still splits; the paisa goes on credit.
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: 99999 }),
    { kind: "split", cashPaisa: 99999, creditPaisa: 1 },
  );
  // Full amount typed — a cash sale, nothing on credit; over
  // the total keeps the typed given so change is handed back.
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: 100000 }),
    { kind: "paid", cashPaisa: 100000, creditPaisa: 0 },
  );
  assert.deepEqual(
    resolveCreditCashSplit({ totalPaisa: 100000, cashPaidPaisa: 150000 }),
    { kind: "paid", cashPaisa: 150000, creditPaisa: 0 },
  );
});

test("total discount percent converts Rs to % (owner Dec 14)", () => {
  assert.equal(totalDiscountPercent({ lineDiscPaisa: 15000, unitPricePaisa: 125000, qty: 1 }), 12);
  assert.equal(totalDiscountPercent({ lineDiscPaisa: 5000, unitPricePaisa: 140000, qty: 1 }), 3.57);
  assert.equal(formatDiscountPercent(12), "12");
  assert.equal(formatDiscountPercent(3.57), "3.57");
  assert.equal(formatDiscountPercent(0), "");
  assert.equal(totalDiscountPercent({ lineDiscPaisa: 0, unitPricePaisa: 140000, qty: 1 }), 0);
});

test("DISC% typed digit-by-digit lands on the typed total (audit Dec 15)", () => {
  // Rs 1,000 line, 5% Default Discount (Rs 50 scheme slice).
  // Half-typed "2" is below the scheme slice: manual stays 0 and
  // the total stays Rs 50 — the raw-text input (Classic + Cards)
  // keeps "2" on screen instead of snapping back to "5", so the
  // next digit makes "20", never "50".
  const grossPaisa = 100000;
  const schemePaisa = 5000;
  assert.equal(
    manualDiscountPercentFromTotal({ typedTotalPercent: 2, grossPaisa, schemePaisa }),
    0,
  );
  const manual = manualDiscountPercentFromTotal({
    typedTotalPercent: 20,
    grossPaisa,
    schemePaisa,
  });
  assert.equal(manual, 15);
  // Footer tie: manual Rs 150 + scheme Rs 50 = DISC Rs 200 = 20%.
  const line = computeCheckoutLinePaisa({
    unitPricePaisa: grossPaisa,
    qty: 1,
    discountPercent: manual,
  });
  assert.equal(line.discountPaisa + schemePaisa, 20000);
  assert.equal(
    totalDiscountPercent({
      lineDiscPaisa: line.discountPaisa + schemePaisa,
      unitPricePaisa: grossPaisa,
      qty: 1,
    }),
    20,
  );
  // No scheme: typed percent is the manual percent exactly.
  assert.equal(
    manualDiscountPercentFromTotal({ typedTotalPercent: 20, grossPaisa, schemePaisa: 0 }),
    20,
  );
});
