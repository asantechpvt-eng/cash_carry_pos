// Mix4 slice C till-sale audit guards: exact-figure regressions for
// the sale money paths (GST base, below-cost allocation, scheme caps,
// split/status parsing, held-bill round-trip, return rounding).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeBillDiscountPaisa } from "./retail-bill.ts";
import { belowCostViolation } from "./retail-below-cost.ts";
import { parseHeldBill } from "./retail-held-receipts.ts";
import { parseRetailSaleBody } from "./retail-sale.ts";
import { computeSaleReturn } from "./retail-sale-returns.ts";
import {
  evaluateSchemes,
  netUnitPriceAfterManualAndDefaultDiscount,
  type RetailScheme,
} from "./retail-schemes.ts";
import { validateRailSplit } from "./retail-split.ts";
import {
  allocateBillLevelDiscountPaisa,
  billLevelDiscountPaisa,
  computeRetailTax,
} from "./retail-tax.ts";

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const C1 = "33333333-3333-4333-8333-333333333333";

test("GST: line discount is not taken twice (screen total = stored total)", () => {
  // Rs 1,000 line, Rs 100 line discount, no bill-level discount.
  // Taxable is Rs 900; 18% exclusive GST is Rs 162; payable Rs 1,062.
  const billLevel = billLevelDiscountPaisa({
    billDiscountPaisa: 0,
    schemeDiscountPaisa: 0,
    customerDiscountPaisa: 0,
    couponDiscountPaisa: 0,
    loyaltyRedeemPaisa: 0,
  });
  const tax = computeRetailTax({
    lineTotalsPaisa: [90000],
    discountPaisa: billLevel,
    ratePercent: 18,
    inclusive: false,
    enabled: true,
  });
  assert.equal(tax.tax_paisa, 16200);
  assert.equal(tax.payable_paisa, 106200);
  const counter = readFileSync(new URL("../app/retail/counter/CounterApp.tsx", import.meta.url), "utf8");
  const store = readFileSync(new URL("./retail-sale-store.ts", import.meta.url), "utf8");
  assert.match(counter, /discountPaisa: billLevelDiscountPaisa\(/);
  assert.match(store, /discountPaisa: billLevelDiscountPaisa\(/);
});

test("bill discount in rupees cannot exceed the net left after line and scheme discounts", () => {
  // Gross Rs 1,000, line discount Rs 900, scheme Rs 0: only Rs 100 is
  // left on discountable lines, so a typed Rs 1,000 bill discount
  // applies Rs 100 and the payable is Rs 0, never negative.
  assert.equal(
    computeBillDiscountPaisa({
      subtotalPaisa: 100000,
      percentBasePaisa: 10000,
      mode: "rupees",
      value: 100000,
    }),
    10000,
  );
});

test("below cost: a positive receipt adjustment offsets a bill discount", () => {
  const line = {
    name: "Item",
    qty: 1,
    baseQty: 1,
    grossPaisa: 100000,
    lineDiscountPaisa: 0,
    schemeDiscountPaisa: 0,
    costPaisa: 60000,
  };
  // Bill discount Rs 500 less positive adjustment Rs 100 = Rs 400
  // effective discount; net Rs 600 is exactly cost and is allowed.
  assert.equal(belowCostViolation([line], 50000, 10000), null);
  assert.match(belowCostViolation([line], 50000, 9999)!, /below cost/);
});

test("below cost: bill discount is not diluted across a not-for-discount line", () => {
  const discountable = {
    name: "Discountable",
    qty: 1,
    baseQty: 1,
    grossPaisa: 100000,
    lineDiscountPaisa: 0,
    schemeDiscountPaisa: 0,
    costPaisa: 60000,
  };
  const notForDiscount = {
    name: "Fixed price",
    qty: 1,
    baseQty: 1,
    grossPaisa: 900000,
    lineDiscountPaisa: 0,
    schemeDiscountPaisa: 0,
    costPaisa: 10000,
    notForDiscount: true,
  };
  // The Rs 500 bill discount can only touch the discountable line:
  // its net is Rs 500, below its Rs 600 cost.
  assert.match(
    belowCostViolation([discountable, notForDiscount], 50000, 0)!,
    /Discountable/,
  );
});

test("scheme discount cannot exceed the line net left after the manual discount", () => {
  const flat: RetailScheme = {
    id: "s1",
    name: "Default discount",
    type: "flat_off",
    config: { productId: P1, amountPaisa: 20000, defaultDiscount: true },
    starts_at: null,
    ends_at: null,
    is_active: true,
  };
  // Gross Rs 1,000, manual discount Rs 900, net Rs 100. A Rs 200
  // scheme saving can only take the remaining Rs 100.
  const ev = evaluateSchemes(
    [{ productId: P1, unitId: null, category: null, qty: 1, unitPricePaisa: 100000, lineTotalPaisa: 10000 }],
    [flat],
    new Date("2026-12-18T00:00:00Z"),
  );
  assert.equal(ev.lineDiscountsPaisa[0], 10000);
  assert.equal(ev.totalDiscountPaisa, 10000);
  assert.equal(ev.applications[0].discountPaisa, 10000);
});

test("bundle: duplicate product needs aggregate and discount caps at set net value", () => {
  const bundle: RetailScheme = {
    id: "b1",
    name: "Bundle",
    type: "bundle",
    config: {
      lines: [
        { productId: P1, qty: 1 },
        { productId: P1, qty: 1 },
      ],
      discountPaisa: 50000,
    },
    starts_at: null,
    ends_at: null,
    is_active: true,
  };
  const one = evaluateSchemes(
    [{ productId: P1, unitId: null, category: null, qty: 1, unitPricePaisa: 10000, lineTotalPaisa: 10000 }],
    [bundle],
    new Date("2026-12-18T00:00:00Z"),
  );
  assert.equal(one.totalDiscountPaisa, 0);
  const two = evaluateSchemes(
    [{ productId: P1, unitId: null, category: null, qty: 2, unitPricePaisa: 10000, lineTotalPaisa: 20000 }],
    [bundle],
    new Date("2026-12-18T00:00:00Z"),
  );
  // One set is worth Rs 200 net, so a Rs 500 bundle discount caps there.
  assert.equal(two.totalDiscountPaisa, 20000);
  assert.equal(two.applications[0].discountPaisa, 20000);
});

test("split legs with an unpaid status are refused instead of double-booking khata", () => {
  const parsed = parseRetailSaleBody({
    items: [{ productId: P1, qty: 1 }],
    payment: { method: "split", givenPaisa: 100000 },
    customerId: C1,
    paymentStatus: "unpaid",
    splitLegs: [
      { method: "cash", amountPaisa: 60000 },
      { method: "card", amountPaisa: 40000 },
    ],
  });
  assert.ok("error" in parsed);
});

test("rail split amounts must be whole paisa so legs sum exactly", () => {
  const result = validateRailSplit({
    hasLines: true,
    totalPaisa: 10000,
    amounts: { cash: 5000.5, card: 4999.5 },
    enabledMethods: ["cash", "card"],
    hasCustomer: false,
    creditAllowed: false,
    busy: false,
  });
  assert.equal(result.ok, false);
});

test("held bill round-trip keeps walk-in name, percent tick, credit tick and return lines", () => {
  const parsed = parseHeldBill({
    id: "hold-1",
    lines: [
      { productId: P1, qty: 1, unitPricePaisa: 10000, discountPercent: 0, priceOverridePaisa: null },
      { productId: P2, qty: -1, unitPricePaisa: 5000, discountPercent: 0, priceOverridePaisa: null },
    ],
    discountInput: "10",
    discountMode: "percent",
    walkInName: "Walk In Name",
    customerDiscountAllowed: false,
    creditAllowed: false,
    returnLines: [
      { key: "r1", saleItemId: "item-1", name: "Old item", unitName: null, unitPricePaisa: 44000, qty: 1, remainingQty: 1 },
    ],
    returnSaleId: "sale-1",
    returnSaleContext: {
      headerDiscountPaisa: 1000,
      headerTaxPaisa: 0,
      taxInclusive: false,
      receiptAdjustmentPaisa: 2500,
      lines: [
        {
          id: "item-1",
          qty: 1,
          lineTotalPaisa: 45000,
          lineDiscountPaisa: 0,
          schemeDiscountPaisa: 1000,
          taxPaisa: 0,
          alreadyReturnedQty: 0,
          discountable: true,
        },
      ],
    },
  });
  assert.ok(!("error" in parsed));
  if ("error" in parsed) return;
  assert.equal(parsed.bill.walkInName, "Walk In Name");
  assert.equal(parsed.bill.customerDiscountAllowed, false);
  assert.equal(parsed.bill.creditAllowed, false);
  assert.equal((parsed.bill.lines as { qty: number }[])[1].qty, -1);
  const context = parsed.bill.returnSaleContext as {
    receiptAdjustmentPaisa?: number;
    lines: { schemeDiscountPaisa?: number }[];
  };
  assert.equal(context.receiptAdjustmentPaisa, 2500);
  assert.equal(context.lines[0].schemeDiscountPaisa, 1000);
});

test("return refund includes the receipt adjustment share", () => {
  // Paid Rs 1,000 + Rs 25 adjustment = Rs 1,025. A full return
  // refunds Rs 1,025, not Rs 1,000.
  const result = computeSaleReturn(
    {
      headerDiscountPaisa: 0,
      headerTaxPaisa: 0,
      taxInclusive: false,
      receiptAdjustmentPaisa: 2500,
      lines: [
        { id: "a", qty: 1, lineTotalPaisa: 100000, lineDiscountPaisa: 0, taxPaisa: 0, alreadyReturnedQty: 0 },
      ],
    },
    [{ saleItemId: "a", qty: 1 }],
  );
  assert.equal(result.totalPaisa, 102500);
});

test("sequential partial returns reconcile to the paisa", () => {
  // Three units worth Rs 1.01 in total. Returning one at a time must
  // refund 34 + 33 + 34 = 101 paisa, never 34 three times.
  const base = {
    headerDiscountPaisa: 0,
    headerTaxPaisa: 0,
    taxInclusive: false,
    lines: [
      { id: "a", qty: 3, lineTotalPaisa: 101, lineDiscountPaisa: 0, taxPaisa: 0, alreadyReturnedQty: 0 },
    ],
  };
  const first = computeSaleReturn(base, [{ saleItemId: "a", qty: 1 }]);
  const second = computeSaleReturn(
    { ...base, lines: [{ ...base.lines[0], alreadyReturnedQty: 1 }] },
    [{ saleItemId: "a", qty: 1 }],
  );
  const third = computeSaleReturn(
    { ...base, lines: [{ ...base.lines[0], alreadyReturnedQty: 2 }] },
    [{ saleItemId: "a", qty: 1 }],
  );
  assert.deepEqual(
    [first.totalPaisa, second.totalPaisa, third.totalPaisa],
    [34, 33, 34],
  );
});


test("cross-mode net identity: percent Default Discount is taken from gross, not after manual discount", () => {
  // Rs 1,000 less 10% manual discount and 10% Default Discount
  // leaves Rs 800. The old after-manual calculation said Rs 810,
  // so a wholesale rate of Rs 810 could merge as the same net and
  // change the bill by Rs 10 per unit.
  assert.equal(
    netUnitPriceAfterManualAndDefaultDiscount({
      unitPricePaisa: 100000,
      manualDiscountPercent: 10,
      value: { type: "percent_off", percent: 10 },
    }),
    80000,
  );
  // Nested child: Rs 100 flat saving on the 1 kg parent is Rs 50
  // on a 500 g child; Rs 1,000 less 10% manual and Rs 50 is Rs 850.
  assert.equal(
    netUnitPriceAfterManualAndDefaultDiscount({
      unitPricePaisa: 100000,
      manualDiscountPercent: 10,
      value: { type: "flat_off", amountPaisa: 10000 },
      factorToBase: 0.5,
    }),
    85000,
  );
  // The Default Discount still cannot take the line below zero.
  assert.equal(
    netUnitPriceAfterManualAndDefaultDiscount({
      unitPricePaisa: 100000,
      manualDiscountPercent: 90,
      value: { type: "percent_off", percent: 10 },
    }),
    0,
  );
});


test("GST: restricted bill discount does not dilute tax across a not-for-discount line", () => {
  // Discountable Rs 1,000 at 18% GST plus not-for-discount
  // Rs 9,000 at 0%. A Rs 500 bill discount may touch only the
  // first line, leaving Rs 500 taxable and Rs 90 GST. Spreading
  // it pro-rata left Rs 950 taxable and charged Rs 171 GST.
  const lineTotalsPaisa = [100000, 900000];
  const allocations = allocateBillLevelDiscountPaisa({
    lineTotalsPaisa,
    discountable: [true, false],
    restrictedDiscountPaisa: 50000,
    wholeBillDiscountPaisa: 0,
  });
  assert.deepEqual(allocations, [50000, 0]);
  const tax = computeRetailTax({
    lineTotalsPaisa,
    discountPaisa: 50000,
    discountAllocationsPaisa: allocations,
    ratePercent: 18,
    inclusive: false,
    enabled: true,
    lineRatesPercent: [18, 0],
  });
  assert.deepEqual(tax.line_tax_paisa, [9000, 0]);
  assert.equal(tax.tax_paisa, 9000);
  assert.equal(tax.payable_paisa, 959000);
});
