// Unit tests for the single billing engine (node:test, no dependencies).
// The first test is THE Phase 2 acceptance gate: the reference sale taken
// from the competitor test — Zinger Rs 380 + Mango Lassi Rs 180, Staff Meal
// discount 12%, service Rs 17, GST 18% -> total Rs 602, change Rs 398.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocateProRata,
  campaignScheduleState,
  computeBill,
  dealScheduleState,
  includedTaxOfPaisa,
  isCampaignEligible,
  isDealEligible,
  karachiMoment,
  lineUnitPricePaisa,
  netOfInclusivePaisa,
  percentOfPaisa,
  roundMoney,
  settlePayments,
  type BillInput,
  type CampaignInput,
  type DealMoment,
  type DealScheduleInput,
} from "./index.ts";

const ACCEPTANCE: BillInput = {
  lines: [
    { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18 },
    { name: "Mango Lassi", qty: 1, basePricePaisa: 18000, taxRatePercent: 18 },
  ],
  discount: {
    kind: "rule",
    rule: {
      id: "rule-staff-meal",
      name: "Staff Meal",
      discountType: "percent",
      valuePercent: 12,
      minBillPaisa: 0,
      capPaisa: null,
      requiresApproval: false,
      isActive: true,
    },
  },
  serviceCharges: [
    { name: "Service", chargeType: "fixed", valuePaisa: 1700 },
  ],
  rounding: "nearest_rupee",
};

test("ACCEPTANCE: the Rs 602 reference sale, exact to the paisa", () => {
  const bill = computeBill(ACCEPTANCE);
  assert.equal(bill.subtotalPaisa, 56000);
  assert.equal(bill.discount.status, "applied");
  // 12% of 56000 = 6720 exact; tenant rounding (nearest rupee) -> 6700.
  assert.equal(bill.discountTotalPaisa, 6700);
  assert.equal(bill.serviceTotalPaisa, 1700);
  // GST 18% on (56000 - 6700 + 1700) = 51000 -> 9180 exact -> Rs 92 rounded.
  assert.equal(bill.taxTotalPaisa, 9200);
  assert.equal(bill.grandTotalPaisa, 60200);
  assert.deepEqual(
    bill.taxGroups,
    [{ ratePercent: 18, taxablePaisa: 51000, taxPaisa: 9200, includedPaisa: 0 }],
  );
  // Per-line taxes are an exact allocation of the group tax.
  assert.equal(
    bill.lines.reduce((a, l) => a + l.taxPaisa, 0),
    bill.taxTotalPaisa,
  );
  assert.equal(
    bill.lines.reduce((a, l) => a + l.orderDiscountPaisa, 0),
    bill.discountTotalPaisa,
  );
  // Change from Rs 1,000 cash.
  const settle = settlePayments(bill.grandTotalPaisa, [
    { methodType: "cash", amountPaisa: 60200, tenderedPaisa: 100000 },
  ]);
  assert.deepEqual(settle, { ok: true, totalPaidPaisa: 60200, changePaisa: 39800 });
});

test("rounding off: same sale keeps exact paisa throughout", () => {
  const bill = computeBill({ ...ACCEPTANCE, rounding: "none" });
  assert.equal(bill.discountTotalPaisa, 6720);
  // Taxable base is now 56000 - 6720 + 1700 = 50980; 18% = 9176.4 -> 9176.
  assert.deepEqual(bill.taxGroups, [
    { ratePercent: 18, taxablePaisa: 50980, taxPaisa: 9176, includedPaisa: 0 },
  ]);
  assert.equal(bill.taxTotalPaisa, 9176);
  assert.equal(bill.grandTotalPaisa, 60156);
});

test("cap clamps the discount and REPORTS the clamp (never silent)", () => {
  const bill = computeBill({
    lines: [{ name: "Platter", qty: 1, basePricePaisa: 56000, taxRatePercent: 0 }],
    discount: {
      kind: "rule",
      rule: {
        name: "Half Off",
        discountType: "percent",
        valuePercent: 50,
        capPaisa: 10000,
      },
    },
    rounding: "none",
  });
  assert.equal(bill.discount.status, "applied");
  if (bill.discount.status === "applied") {
    assert.equal(bill.discount.capped, true);
    assert.equal(bill.discount.uncappedPaisa, 28000);
    assert.equal(bill.discount.amountPaisa, 10000);
  }
  assert.equal(bill.grandTotalPaisa, 46000);
});

test("min-bill not met: discount rejected with an explicit reason", () => {
  const bill = computeBill({
    lines: [{ name: "Tea", qty: 1, basePricePaisa: 56000, taxRatePercent: 0 }],
    discount: {
      kind: "rule",
      rule: {
        name: "Big Spender",
        discountType: "percent",
        valuePercent: 10,
        minBillPaisa: 100000,
      },
    },
  });
  assert.equal(bill.discount.status, "rejected");
  if (bill.discount.status === "rejected") {
    assert.equal(bill.discount.code, "MIN_BILL_NOT_MET");
    assert.match(bill.discount.message, /100000/);
  }
  assert.equal(bill.discountTotalPaisa, 0);
  assert.equal(bill.grandTotalPaisa, 56000);
});

test("expired rule is rejected; approval rule waits for approval", () => {
  const base: BillInput = {
    lines: [{ name: "Karahi", qty: 1, basePricePaisa: 200000, taxRatePercent: 0 }],
    evaluatedAt: "2026-10-10T12:00:00Z",
  };
  const expired = computeBill({
    ...base,
    discount: {
      kind: "rule",
      rule: {
        name: "Eid Offer",
        discountType: "percent",
        valuePercent: 10,
        validTo: "2026-06-01T00:00:00Z",
      },
    },
  });
  assert.equal(expired.discount.status, "rejected");
  if (expired.discount.status === "rejected") {
    assert.equal(expired.discount.code, "EXPIRED");
  }

  const needsApproval: BillInput = {
    ...base,
    discount: {
      kind: "rule",
      rule: {
        name: "Manager Special",
        discountType: "percent",
        valuePercent: 20,
        requiresApproval: true,
      },
    },
  };
  const waiting = computeBill(needsApproval);
  assert.equal(waiting.discount.status, "approval_required");
  if (waiting.discount.status === "approval_required") {
    assert.equal(waiting.discount.amountPaisa, 40000);
  }
  // Not applied while waiting: the bill stands undiscounted.
  assert.equal(waiting.discountTotalPaisa, 0);
  assert.equal(waiting.grandTotalPaisa, 200000);

  const approved = computeBill({ ...needsApproval, discountApprovalGranted: true });
  assert.equal(approved.discount.status, "applied");
  if (approved.discount.status === "applied") {
    assert.equal(approved.discount.approvalUsed, true);
  }
  assert.equal(approved.discountTotalPaisa, 40000);
  assert.equal(approved.grandTotalPaisa, 160000);
});

test("variant + addon price composition", () => {
  const line = {
    name: "Zinger",
    qty: 2,
    basePricePaisa: 30000,
    variantDeltaPaisa: 5000,
    addons: [
      { name: "Extra Cheese", pricePaisa: 2000 },
      { name: "Extra Sauce", pricePaisa: 1500, qty: 2 },
    ],
    taxRatePercent: 0,
  };
  // unit = 30000 + 5000 + 2000 + 2*1500 = 40000
  assert.equal(lineUnitPricePaisa(line), 40000);
  const bill = computeBill({ lines: [line] });
  assert.equal(bill.lines[0].unitPricePaisa, 40000);
  assert.equal(bill.subtotalPaisa, 80000);
  assert.equal(bill.grandTotalPaisa, 80000);
});

test("deal line prices at the deal's fixed price", () => {
  const bill = computeBill({
    lines: [
      { name: "Family Deal", qty: 1, basePricePaisa: 99900, taxRatePercent: 0 },
      { name: "Family Deal", qty: 1, basePricePaisa: 99900, taxRatePercent: 0 },
    ],
  });
  assert.equal(bill.subtotalPaisa, 199800);
  assert.equal(bill.grandTotalPaisa, 199800);
});

test("mixed tax rates: tax groups computed separately, service taxed in base", () => {
  const bill = computeBill({
    lines: [
      { name: "Taxed", qty: 1, basePricePaisa: 100000, taxRatePercent: 18 },
      { name: "Exempt", qty: 1, basePricePaisa: 100000, taxRatePercent: 0 },
    ],
    serviceCharges: [{ name: "Service", chargeType: "fixed", valuePaisa: 10000 }],
    rounding: "none",
  });
  // Service splits 5000/5000 across the two equal lines; only the 18%
  // group's base (105000) is taxed: 18900.
  assert.deepEqual(bill.taxGroups, [
    { ratePercent: 0, taxablePaisa: 105000, taxPaisa: 0, includedPaisa: 0 },
    { ratePercent: 18, taxablePaisa: 105000, taxPaisa: 18900, includedPaisa: 0 },
  ]);
  assert.equal(bill.grandTotalPaisa, 228900);
});

test("percent service charge applies to the discounted subtotal", () => {
  const bill = computeBill({
    lines: [{ name: "Dinner", qty: 1, basePricePaisa: 100000, taxRatePercent: 0 }],
    discount: {
      kind: "manual",
      discountType: "percent",
      valuePercent: 10,
      name: "Promo",
    },
    serviceCharges: [
      { name: "Service 5%", chargeType: "percent", valuePercent: 5 },
    ],
    rounding: "none",
  });
  assert.equal(bill.discountTotalPaisa, 10000);
  assert.equal(bill.serviceTotalPaisa, 4500); // 5% of 90000, not of 100000
  assert.equal(bill.grandTotalPaisa, 94500);
});

test("split payments: card + cash, change only from the cash tender", () => {
  const settle = settlePayments(60200, [
    { methodType: "card", amountPaisa: 40000, tenderedPaisa: 40000 },
    { methodType: "cash", amountPaisa: 20200, tenderedPaisa: 25000 },
  ]);
  assert.deepEqual(settle, { ok: true, totalPaidPaisa: 60200, changePaisa: 4800 });

  const under = settlePayments(60200, [
    { methodType: "cash", amountPaisa: 60000, tenderedPaisa: 60000 },
  ]);
  assert.equal(under.ok, false);
  if (!under.ok) assert.equal(under.code, "UNDERPAID");

  const cardOver = settlePayments(60200, [
    { methodType: "card", amountPaisa: 60200, tenderedPaisa: 70000 },
  ]);
  assert.equal(cardOver.ok, false);
  if (!cardOver.ok) assert.equal(cardOver.code, "OVER_TENDER_NON_CASH");
});

test("percent + rounding primitives are exact", () => {
  assert.equal(percentOfPaisa(56000, 12), 6720);
  assert.equal(percentOfPaisa(51000, "18.000"), 9180);
  assert.equal(percentOfPaisa(100, 16.5), 17); // 16.5 -> 17 half-up
  assert.equal(roundMoney(6720, "nearest_rupee"), 6700);
  assert.equal(roundMoney(9180, "nearest_rupee"), 9200);
  assert.equal(roundMoney(9180, "none"), 9180);
  assert.deepEqual(allocateProRata(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(allocateProRata(0, [5, 5]), [0, 0]);
});

test("delivery fee: flat, untaxed, added after tax (Phase 6)", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18 },
      { name: "Mango Lassi", qty: 1, basePricePaisa: 18000, taxRatePercent: 18 },
    ],
    deliveryFeePaisa: 15000,
    rounding: "none",
  });
  assert.equal(bill.subtotalPaisa, 56000);
  // Tax is computed on the food only: 18% of 56000 = 10080. The fee is
  // NOT in the taxable base.
  assert.equal(bill.taxTotalPaisa, 10080);
  assert.equal(bill.deliveryFeePaisa, 15000);
  assert.equal(bill.grandTotalPaisa, 56000 + 10080 + 15000);
});

test("delivery fee defaults to 0 — the Rs 602 acceptance is untouched", () => {
  const bill = computeBill(ACCEPTANCE);
  assert.equal(bill.deliveryFeePaisa, 0);
  assert.equal(bill.grandTotalPaisa, 60200);
});

test("delivery fee rejects bad money loudly", () => {
  assert.throws(
    () => computeBill({ lines: [], deliveryFeePaisa: -1 }),
    /deliveryFeePaisa/,
  );
  assert.throws(
    () => computeBill({ lines: [], deliveryFeePaisa: 100.5 }),
    /deliveryFeePaisa/,
  );
});

// ---------------------------------------------------------------------------
// Tax-INCLUSIVE pricing (schema 014): the menu price is what the customer
// pays; the engine extracts the tax — net = round_half_up(gross * 100 /
// (100 + rate)), tax = gross - net — per line, after discounts.
// ---------------------------------------------------------------------------

/** The stored-figures identity every report relies on:
 *  subtotal - discount + service + delivery + tax = grand. */
function assertIdentity(bill: ReturnType<typeof computeBill>) {
  const storedDiscount = bill.lineDiscountTotalPaisa + bill.discountTotalPaisa;
  assert.equal(
    bill.subtotalPaisa -
      storedDiscount +
      bill.serviceTotalPaisa +
      bill.deliveryFeePaisa +
      bill.taxTotalPaisa,
    bill.grandTotalPaisa,
    "stored identity: subtotal - discount + service + delivery + tax = grand",
  );
  assert.equal(
    bill.lines.reduce((a, l) => a + l.taxPaisa, 0),
    bill.taxTotalPaisa,
    "line taxes sum to the order tax",
  );
}

test("inclusive extraction: the paisa-exact split", () => {
  // Rs 380 at 18%: net 32203, tax 5797 (38000 * 100 / 118 = 32203.38...).
  assert.equal(netOfInclusivePaisa(38000, 18), 32203);
  assert.equal(includedTaxOfPaisa(38000, 18), 5797);
  // Rs 180 at 18%: net 15254, tax 2746.
  assert.equal(netOfInclusivePaisa(18000, 18), 15254);
  assert.equal(includedTaxOfPaisa(18000, 18), 2746);
  // Zero rate extracts nothing; net + tax = gross on every amount.
  assert.equal(includedTaxOfPaisa(12345, 0), 0);
  for (const gross of [1, 59, 100, 999, 12345, 100000]) {
    assert.equal(
      netOfInclusivePaisa(gross, 18) + includedTaxOfPaisa(gross, 18),
      gross,
    );
  }
});

test("inclusive: the owner's Zinger — Rs 380 on the menu is Rs 380 on the bill", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
    ],
  });
  assert.equal(bill.grandTotalPaisa, 38000);
  assert.equal(bill.taxTotalPaisa, 5797);
  assert.equal(bill.includedTaxPaisa, 5797);
  // Subtotal stores the NET; reports/accounting reconcile on it.
  assert.equal(bill.subtotalPaisa, 32203);
  assert.deepEqual(bill.taxGroups, [
    { ratePercent: 18, taxablePaisa: 32203, taxPaisa: 5797, includedPaisa: 5797 },
  ]);
  const line = bill.lines[0];
  assert.equal(line.taxInclusive, true);
  assert.equal(line.taxablePaisa, 32203);
  assert.equal(line.taxPaisa, 5797);
  assert.equal(line.includedTaxPaisa, 5797);
  assertIdentity(bill);
});

test("inclusive basket: 380 + 180 totals 560, tax is the sum of line taxes", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
      { name: "Mint Margarita", qty: 1, basePricePaisa: 18000, taxRatePercent: 18, taxInclusive: true },
    ],
  });
  assert.equal(bill.grandTotalPaisa, 56000);
  // Per-line extraction: 5797 + 2746 = 8543 (a single group extraction
  // of 56000 would give 8542 — the per-line rule is deliberate).
  assert.equal(bill.taxTotalPaisa, 8543);
  assert.equal(bill.includedTaxPaisa, 8543);
  assert.equal(bill.subtotalPaisa, 47457);
  assertIdentity(bill);
});

test("inclusive + order discount: discount first, tax extracted from what is left", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
    ],
    discount: { kind: "manual", discountType: "percent", valuePercent: 10, name: "Promo" },
  });
  assert.equal(bill.discountTotalPaisa, 3800);
  assert.equal(bill.grandTotalPaisa, 34200);
  // Discounted gross 34200: net = round(34200 * 100 / 118) = 28983,
  // tax = 34200 - 28983 = 5217; net + tax = gross on the line.
  assert.equal(bill.taxTotalPaisa, 5217);
  assert.equal(bill.lines[0].taxablePaisa, 28983);
  assert.equal(
    bill.lines[0].taxablePaisa + bill.lines[0].taxPaisa,
    34200,
  );
  assert.equal(bill.subtotalPaisa, 32783);
  assertIdentity(bill);
});

test("inclusive + line discount: same discounted figures", () => {
  const bill = computeBill({
    lines: [
      {
        name: "Zinger Burger", qty: 1, basePricePaisa: 38000,
        taxRatePercent: 18, taxInclusive: true, lineDiscountPaisa: 3800,
      },
    ],
  });
  assert.equal(bill.grandTotalPaisa, 34200);
  assert.equal(bill.taxTotalPaisa, 5217);
  assert.equal(bill.lineDiscountTotalPaisa, 3800);
  assertIdentity(bill);
});

test("inclusive + service charge: service keeps its added-tax treatment", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
    ],
    serviceCharges: [{ name: "Service", chargeType: "fixed", valuePaisa: 1700 }],
  });
  // Item tax extracted (5797); service is not a menu price, so its tax
  // is computed and ADDED: 18% of 1700 = 306.
  assert.equal(bill.taxTotalPaisa, 6103);
  assert.equal(bill.includedTaxPaisa, 5797);
  assert.equal(bill.grandTotalPaisa, 40006);
  assert.equal(bill.lines[0].taxablePaisa, 32203 + 1700);
  assert.equal(bill.lines[0].taxPaisa, 6103);
  assertIdentity(bill);
});

test("mixed basket: inclusive and exclusive lines under one rate", () => {
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
      { name: "Mint Margarita", qty: 1, basePricePaisa: 18000, taxRatePercent: 18 },
    ],
  });
  // Drink taxed on top as before: 18% of 18000 = 3240. Zinger extracted
  // 5797. The customer pays 380.00 + 180.00 + 32.40 = 592.40.
  assert.equal(bill.taxTotalPaisa, 9037);
  assert.equal(bill.includedTaxPaisa, 5797);
  assert.equal(bill.grandTotalPaisa, 59240);
  assert.equal(bill.subtotalPaisa, 50203);
  assert.deepEqual(bill.taxGroups, [
    { ratePercent: 18, taxablePaisa: 50203, taxPaisa: 9037, includedPaisa: 5797 },
  ]);
  assert.equal(bill.lines[0].taxPaisa, 5797);
  assert.equal(bill.lines[1].taxPaisa, 3240);
  assert.equal(bill.lines[1].taxInclusive, false);
  assertIdentity(bill);
});

test("inclusive with qty and addons: extraction runs on the composed gross", () => {
  const bill = computeBill({
    lines: [
      {
        name: "Deal", qty: 2, basePricePaisa: 30000,
        addons: [{ name: "Extra cheese", pricePaisa: 5000, qty: 1 }],
        taxRatePercent: 18, taxInclusive: true,
      },
    ],
  });
  assert.equal(bill.grandTotalPaisa, 70000);
  // net = round(70000 * 100 / 118) = 59322; tax = 10678.
  assert.equal(bill.taxTotalPaisa, 10678);
  assert.equal(bill.subtotalPaisa, 59322);
  assertIdentity(bill);
});

test("exclusive regression: flag OFF reproduces today's figures exactly", () => {
  const zinger = computeBill({
    lines: [{ name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18 }],
  });
  assert.equal(zinger.taxTotalPaisa, 6840);
  assert.equal(zinger.grandTotalPaisa, 44840);
  assert.equal(zinger.subtotalPaisa, 38000);
  assert.equal(zinger.includedTaxPaisa, 0);

  const basket = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18 },
      { name: "Mint Margarita", qty: 1, basePricePaisa: 18000, taxRatePercent: 18 },
    ],
  });
  assert.equal(basket.taxTotalPaisa, 10080);
  assert.equal(basket.grandTotalPaisa, 66080);
  assert.equal(basket.subtotalPaisa, 56000);
  assertIdentity(basket);
});

// ---------------------------------------------------------------------------
// Deal schedules (schema 018): eligibility, channel targeting, display state.
// 2026-10-12 is a Monday; 2026-10-17 is a Saturday; 2026-10-18 a Sunday.
// ---------------------------------------------------------------------------

const MON_NOON: DealMoment = { date: "2026-10-12", weekdayBit: 1, minutes: 12 * 60 };

test("karachiMoment: UTC instants land on the right Karachi date/weekday/minutes", () => {
  // 00:30 UTC = 05:30 PKT the same day (Monday).
  const a = karachiMoment(new Date("2026-10-12T00:30:00.000Z"));
  assert.equal(a.date, "2026-10-12");
  assert.equal(a.weekdayBit, 1);
  assert.equal(a.minutes, 330);
  // 20:00 UTC on the 11th is already 01:00 PKT on the 12th (Monday).
  const b = karachiMoment(new Date("2026-10-11T20:00:00.000Z"));
  assert.equal(b.date, "2026-10-12");
  assert.equal(b.weekdayBit, 1);
  assert.equal(b.minutes, 60);
  // Sunday afternoon PKT: 10:00 UTC = 15:00 PKT, Sunday bit = 64.
  const c = karachiMoment(new Date("2026-10-11T10:00:00.000Z"));
  assert.equal(c.date, "2026-10-11");
  assert.equal(c.weekdayBit, 64);
  assert.equal(c.minutes, 900);
});

test("deal schedule: no window = always eligible on both channels, state 'always'", () => {
  const deal: DealScheduleInput = { isActive: true };
  assert.equal(isDealEligible(deal, MON_NOON, "till"), true);
  assert.equal(isDealEligible(deal, MON_NOON, "storefront"), true);
  assert.equal(dealScheduleState(deal, MON_NOON), "always");
  // Channel restriction alone is NOT a schedule: state stays 'always'.
  assert.equal(dealScheduleState({ appliesTo: "till" }, MON_NOON), "always");
});

test("deal schedule: date window is inclusive on both ends, expires the day after", () => {
  const deal: DealScheduleInput = { validFrom: "2026-10-13", validTo: "2026-10-15" };
  const day = (date: string): DealMoment => ({ date, weekdayBit: 1, minutes: 720 });
  assert.equal(isDealEligible(deal, day("2026-10-12"), "till"), false); // before
  assert.equal(dealScheduleState(deal, day("2026-10-12")), "scheduled");
  assert.equal(isDealEligible(deal, day("2026-10-13"), "till"), true); // first day
  assert.equal(isDealEligible(deal, day("2026-10-15"), "till"), true); // last day
  assert.equal(dealScheduleState(deal, day("2026-10-15")), "active_now");
  assert.equal(isDealEligible(deal, day("2026-10-16"), "till"), false); // after
  assert.equal(dealScheduleState(deal, day("2026-10-16")), "expired");
});

test("deal schedule: weekday bitmask (Mon–Fri = 31) excludes the weekend", () => {
  const deal: DealScheduleInput = { weekdays: 31 };
  assert.equal(isDealEligible(deal, MON_NOON, "till"), true); // Monday
  const sat: DealMoment = { date: "2026-10-17", weekdayBit: 32, minutes: 720 };
  const sun: DealMoment = { date: "2026-10-18", weekdayBit: 64, minutes: 720 };
  assert.equal(isDealEligible(deal, sat, "till"), false);
  assert.equal(isDealEligible(deal, sun, "till"), false);
  assert.equal(dealScheduleState(deal, sat), "scheduled");
  // Weekend-only deal (Sat+Sun = 96): closed Monday, open Saturday.
  const wknd: DealScheduleInput = { weekdays: 96 };
  assert.equal(isDealEligible(wknd, MON_NOON, "till"), false);
  assert.equal(isDealEligible(wknd, sat, "till"), true);
});

test("deal schedule: daily time window, minute precision, same-day only", () => {
  const deal: DealScheduleInput = { timeFrom: "12:00", timeTo: "15:00" };
  const at = (minutes: number): DealMoment => ({ date: "2026-10-12", weekdayBit: 1, minutes });
  assert.equal(isDealEligible(deal, at(11 * 60 + 59), "till"), false);
  assert.equal(isDealEligible(deal, at(12 * 60), "till"), true);
  assert.equal(isDealEligible(deal, at(15 * 60), "till"), true); // end minute inclusive
  assert.equal(isDealEligible(deal, at(15 * 60 + 1), "till"), false);
  assert.equal(dealScheduleState(deal, at(9 * 60)), "scheduled");
  // One-sided windows: from-only runs to midnight, to-only from midnight.
  assert.equal(isDealEligible({ timeFrom: "18:00" }, at(23 * 60), "till"), true);
  assert.equal(isDealEligible({ timeFrom: "18:00" }, at(17 * 60), "till"), false);
  assert.equal(isDealEligible({ timeTo: "11:00" }, at(10 * 60), "till"), true);
  assert.equal(isDealEligible({ timeTo: "11:00" }, at(12 * 60), "till"), false);
  // 'HH:MM:SS' (what pg returns for TIME) parses the same.
  assert.equal(isDealEligible({ timeFrom: "12:00:00", timeTo: "15:00:00" }, at(13 * 60), "till"), true);
});

test("deal schedule: channel targeting — till covers till only, storefront covers online only", () => {
  const tillOnly: DealScheduleInput = { appliesTo: "till" };
  assert.equal(isDealEligible(tillOnly, MON_NOON, "till"), true);
  assert.equal(isDealEligible(tillOnly, MON_NOON, "storefront"), false);
  const onlineOnly: DealScheduleInput = { appliesTo: "storefront" };
  assert.equal(isDealEligible(onlineOnly, MON_NOON, "till"), false);
  assert.equal(isDealEligible(onlineOnly, MON_NOON, "storefront"), true);
  assert.equal(isDealEligible({ appliesTo: "all" }, MON_NOON, "till"), true);
  assert.equal(isDealEligible({ appliesTo: "all" }, MON_NOON, "storefront"), true);
});

test("deal schedule: inactive deal is never eligible, whatever the window", () => {
  assert.equal(isDealEligible({ isActive: false }, MON_NOON, "till"), false);
  assert.equal(
    isDealEligible({ isActive: false, validFrom: "2026-10-01" }, MON_NOON, "till"),
    false,
  );
});

test("deal pricing through the engine: an eligible deal line prices paisa-exact; an ineligible one is left out", () => {
  // The resolver pattern the order path uses: eligible deal -> its
  // fixed price enters the bill as one line; ineligible deal -> the
  // line never reaches the engine, so the rest of the cart prices
  // exactly as if the deal had not been picked.
  const deal: DealScheduleInput = {
    isActive: true, timeFrom: "12:00", timeTo: "15:00", appliesTo: "all",
  };
  const margarita = { name: "Mint Margarita", qty: 1, basePricePaisa: 18000, taxRatePercent: 0 };
  const dealLine = { name: "Duo Deal", qty: 1, basePricePaisa: 49900, taxRatePercent: 0 };

  const inWindow = karachiMoment(new Date("2026-10-12T08:00:00.000Z")); // 13:00 PKT
  assert.equal(isDealEligible(deal, inWindow, "till"), true);
  const withDeal = computeBill({ lines: [dealLine, margarita] });
  assert.equal(withDeal.grandTotalPaisa, 67900); // 499.00 + 180.00, exact
  assert.equal(withDeal.subtotalPaisa, 67900);

  const outWindow = karachiMoment(new Date("2026-10-12T11:00:00.000Z")); // 16:00 PKT
  assert.equal(isDealEligible(deal, outWindow, "till"), false);
  const withoutDeal = computeBill({ lines: [margarita] });
  assert.equal(withoutDeal.grandTotalPaisa, 18000); // full price, exact
});

// ---------------------------------------------------------------------------
// Campaigns (Promotions)
// ---------------------------------------------------------------------------

const ZINGER_ITEM = {
  name: "Zinger Burger",
  qty: 1,
  basePricePaisa: 38000,
  taxRatePercent: 18,
  itemId: "item-zinger",
  categoryId: "cat-burgers",
};
const MARGARITA_ITEM = {
  name: "Mint Margarita",
  qty: 1,
  basePricePaisa: 18000,
  taxRatePercent: 18,
  itemId: "item-margarita",
  categoryId: "cat-drinks",
};

test("campaign: percent discount hits only the targeted item", () => {
  const camp: CampaignInput = {
    id: "c1", name: "Zinger 10%", kind: "percent", valuePercent: 10,
    targetType: "items", targetIds: ["item-zinger"],
  };
  const bill = computeBill({ lines: [ZINGER_ITEM, MARGARITA_ITEM], campaigns: [camp] });
  // Campaign: 10% of the Zinger line only = 3,800.
  assert.equal(bill.campaigns.totalPaisa, 3800);
  assert.deepEqual(bill.campaigns.applications, [
    { campaignId: "c1", name: "Zinger 10%", amountPaisa: 3800 },
  ]);
  assert.equal(bill.lines[0].campaignDiscountPaisa, 3800);
  assert.equal(bill.lines[1].campaignDiscountPaisa, 0);
  assert.equal(bill.discountTotalPaisa, 3800);
  assert.equal(bill.billDiscountPaisa, 0);
  // Taxable 52,200 @18% -> 9,396; grand = 52,200 + 9,396.
  assert.equal(bill.taxTotalPaisa, 9396);
  assert.equal(bill.grandTotalPaisa, 61596);
  assert.equal(
    bill.lines.reduce((a, l) => a + l.orderDiscountPaisa, 0),
    bill.discountTotalPaisa,
  );
});

test("campaign: fixed amount is per line, and capped at the line's net", () => {
  const camp: CampaignInput = {
    id: "c1", name: "Rs 150 off", kind: "fixed", valuePaisa: 15000,
    targetType: "all",
  };
  // Line gross 10,000 < fixed 15,000 -> capped at 10,000, bill is 0.
  const capped = computeBill({
    lines: [{ name: "Fries", qty: 1, basePricePaisa: 10000, taxRatePercent: 0, itemId: "item-fries" }],
    campaigns: [camp],
  });
  assert.equal(capped.campaigns.totalPaisa, 10000);
  assert.equal(capped.grandTotalPaisa, 0);
  // Qty 3 of Rs 50: fixed applies ONCE to the line (2,000), not per unit.
  const perLine = computeBill({
    lines: [{ name: "Fries", qty: 3, basePricePaisa: 5000, taxRatePercent: 0, itemId: "item-fries" }],
    campaigns: [{ ...camp, valuePaisa: 2000 }],
  });
  assert.equal(perLine.campaigns.totalPaisa, 2000);
  assert.equal(perLine.grandTotalPaisa, 13000);
});

test("campaign: category targeting matches the category, not the item", () => {
  const camp: CampaignInput = {
    id: "c1", name: "Drinks 20%", kind: "percent", valuePercent: 20,
    targetType: "categories", targetIds: ["cat-drinks"],
  };
  const bill = computeBill({ lines: [ZINGER_ITEM, MARGARITA_ITEM], campaigns: [camp] });
  assert.equal(bill.campaigns.totalPaisa, 3600); // 20% of 18,000 only
  assert.equal(bill.lines[0].campaignDiscountPaisa, 0);
  assert.equal(bill.lines[1].campaignDiscountPaisa, 3600);
});

test("campaign: a line gets only its single best campaign", () => {
  const small: CampaignInput = {
    id: "small", name: "10% all", kind: "percent", valuePercent: 10, targetType: "all",
  };
  const big: CampaignInput = {
    id: "big", name: "25% all", kind: "percent", valuePercent: 25, targetType: "all",
  };
  const bill = computeBill({
    lines: [{ name: "Platter", qty: 1, basePricePaisa: 40000, taxRatePercent: 0, itemId: "item-p" }],
    campaigns: [small, big],
  });
  assert.equal(bill.campaigns.totalPaisa, 10000); // 25% only, never 35%
  assert.deepEqual(bill.campaigns.applications, [
    { campaignId: "big", name: "25% all", amountPaisa: 10000 },
  ]);
});

test("campaign: code campaign evaluates exactly like an auto one, and wins ties", () => {
  const auto: CampaignInput = {
    id: "auto", name: "Auto 10%", kind: "percent", valuePercent: 10, targetType: "all",
  };
  const code: CampaignInput = {
    id: "code", name: "Code 15%", kind: "percent", valuePercent: 15, targetType: "all",
  };
  const line = { name: "Platter", qty: 1, basePricePaisa: 20000, taxRatePercent: 0, itemId: "item-p" };
  // Code alone (no auto list) applies.
  const codeOnly = computeBill({ lines: [line], codeCampaign: code });
  assert.equal(codeOnly.campaigns.totalPaisa, 3000);
  // Code + auto: best only (the code's 15%).
  const both = computeBill({ lines: [line], campaigns: [auto], codeCampaign: code });
  assert.equal(both.campaigns.totalPaisa, 3000);
  assert.equal(both.campaigns.applications[0].campaignId, "code");
  // Equal amounts: the presented code wins the attribution tie.
  const tie = computeBill({
    lines: [line],
    campaigns: [auto],
    codeCampaign: { ...code, valuePercent: 10 },
  });
  assert.equal(tie.campaigns.totalPaisa, 2000);
  assert.equal(tie.campaigns.applications[0].campaignId, "code");
});

test("campaign: deal lines and free lines are never targeted", () => {
  const camp: CampaignInput = {
    id: "c1", name: "Half price", kind: "percent", valuePercent: 50, targetType: "all",
  };
  const bill = computeBill({
    lines: [
      { name: "Duo Deal", qty: 1, basePricePaisa: 49900, taxRatePercent: 0, isDeal: true },
      { name: "Extra sauce (free)", qty: 1, basePricePaisa: 2000, taxRatePercent: 0 },
      { name: "Fries", qty: 1, basePricePaisa: 10000, taxRatePercent: 0, itemId: "item-fries" },
    ],
    campaigns: [camp],
  });
  assert.equal(bill.lines[0].campaignDiscountPaisa, 0); // deal untouched
  assert.equal(bill.lines[1].campaignDiscountPaisa, 0); // free line untouched
  assert.equal(bill.lines[2].campaignDiscountPaisa, 5000);
  assert.equal(bill.campaigns.totalPaisa, 5000);
  assert.equal(bill.grandTotalPaisa, 49900 + 2000 + 5000);
});

const ruleSelection = (percent: number) => ({
  kind: "rule" as const,
  rule: {
    id: "rule-x",
    name: `Rule ${percent}%`,
    discountType: "percent" as const,
    valuePercent: percent,
    minBillPaisa: null,
    capPaisa: null,
    requiresApproval: false,
    isActive: true,
  },
});

test("campaign stacking 'highest': the larger of campaign vs bill discount wins, whole", () => {
  const line = { name: "Platter", qty: 1, basePricePaisa: 50000, taxRatePercent: 0, itemId: "item-p" };
  const rule10 = ruleSelection(10);
  const camp20: CampaignInput = {
    id: "c", name: "20% off", kind: "percent", valuePercent: 20, targetType: "all",
  };
  // Campaign 10,000 beats rule 5,000: rule dropped whole.
  const campWins = computeBill({ lines: [line], campaigns: [camp20], discount: rule10 });
  assert.equal(campWins.campaigns.totalPaisa, 10000);
  assert.equal(campWins.billDiscountPaisa, 0);
  assert.equal(campWins.discountTotalPaisa, 10000);
  assert.equal(campWins.discount.status, "none");
  assert.equal(campWins.campaigns.supersededDiscount, true);
  assert.equal(campWins.grandTotalPaisa, 40000);
  // A bigger bill discount (20% rule = 10,000 vs 10% campaign = 5,000)
  // drops the campaigns whole: no applications are reported.
  const rule20 = ruleSelection(20);
  const camp10: CampaignInput = { ...camp20, valuePercent: 10 };
  const billWins = computeBill({ lines: [line], campaigns: [camp10], discount: rule20 });
  assert.equal(billWins.campaigns.totalPaisa, 0);
  assert.deepEqual(billWins.campaigns.applications, []);
  assert.equal(billWins.campaigns.supersededCampaigns, true);
  assert.equal(billWins.billDiscountPaisa, 10000);
  assert.equal(billWins.discountTotalPaisa, 10000);
  assert.equal(billWins.grandTotalPaisa, 40000);
});

test("campaign stacking 'combine': campaign first, bill discount on the remainder", () => {
  const line = { name: "Platter", qty: 1, basePricePaisa: 50000, taxRatePercent: 0, itemId: "item-p" };
  const camp10: CampaignInput = {
    id: "c", name: "10% off", kind: "percent", valuePercent: 10, targetType: "all",
  };
  const rule10 = ruleSelection(10);
  const bill = computeBill({
    lines: [line], campaigns: [camp10], discount: rule10, promotionsStacking: "combine",
  });
  assert.equal(bill.campaigns.totalPaisa, 5000);
  assert.equal(bill.billDiscountPaisa, 4500); // 10% of (50,000 - 5,000)
  assert.equal(bill.discountTotalPaisa, 9500);
  assert.equal(bill.grandTotalPaisa, 40500);
  assert.equal(bill.lines[0].orderDiscountPaisa, 9500);
});

test("campaign: tax-inclusive totals stay exact (total = menu price minus campaign)", () => {
  const camp: CampaignInput = {
    id: "c1", name: "Zinger 10%", kind: "percent", valuePercent: 10,
    targetType: "items", targetIds: ["item-zinger"],
  };
  const bill = computeBill({
    lines: [{ ...ZINGER_ITEM, taxInclusive: true }],
    campaigns: [camp],
  });
  assert.equal(bill.campaigns.totalPaisa, 3800);
  // Discounted gross 34,200; the GST inside it: 34,200 - 28,983 = 5,217.
  assert.equal(bill.includedTaxPaisa, 5217);
  assert.equal(bill.taxTotalPaisa, 5217);
  assert.equal(bill.subtotalPaisa, 38000 - 5217);
  assert.equal(bill.grandTotalPaisa, 34200);
  // Canonical identity: subtotal - (line + order discount) + service
  // + delivery + tax == grand.
  assert.equal(
    bill.subtotalPaisa -
      (bill.lineDiscountTotalPaisa + bill.discountTotalPaisa) +
      bill.serviceTotalPaisa +
      bill.deliveryFeePaisa +
      bill.taxTotalPaisa,
    bill.grandTotalPaisa,
  );
});

test("campaign schedule: date range, weekday bitmask and time window all gate eligibility", () => {
  const sched: DealScheduleInput = {
    isActive: true,
    validFrom: "2026-10-01",
    validTo: "2026-10-31",
    weekdays: 8, // Thursday only (Mon=1, Tue=2, Wed=4, Thu=8)
    timeFrom: "12:00",
    timeTo: "15:00",
  };
  const THU_NOON: DealMoment = { date: "2026-10-15", weekdayBit: 8, minutes: 13 * 60 };
  assert.equal(isCampaignEligible(sched, THU_NOON), true);
  assert.equal(campaignScheduleState(sched, THU_NOON), "active_now");
  // Wrong weekday (Friday).
  assert.equal(isCampaignEligible(sched, { ...THU_NOON, date: "2026-10-16", weekdayBit: 16 }), false);
  // Outside the time window (16:00).
  assert.equal(isCampaignEligible(sched, { ...THU_NOON, minutes: 16 * 60 }), false);
  // Before valid_from / after valid_to.
  assert.equal(
    isCampaignEligible(sched, { date: "2026-09-24", weekdayBit: 8, minutes: 13 * 60 }),
    false,
  );
  assert.equal(
    campaignScheduleState(sched, { date: "2026-11-05", weekdayBit: 8, minutes: 13 * 60 }),
    "expired",
  );
  // Inactive never applies; no schedule at all always applies.
  assert.equal(isCampaignEligible({ ...sched, isActive: false }, THU_NOON), false);
  assert.equal(isCampaignEligible({ isActive: true }, THU_NOON), true);
});

// ---------------------------------------------------------------------------
// Per-bill rate overrides (Desi till, schema 044): the cashier may
// re-price THIS bill's service % and tax % — defaults otherwise.
// ---------------------------------------------------------------------------

// The KKR staging cart: Rs 4,900 of food, tenant default service 8%,
// no tax profile rate (0). The classic no-override figure is
// 490000 + 39200 = 529200 — the staging-verified Rs 5,292.
const KKR_CART: BillInput = {
  lines: [{ name: "Ranja Gosht", qty: 1, basePricePaisa: 490000, taxRatePercent: 0 }],
  serviceCharges: [
    { name: "Service Charge", chargeType: "percent", valuePercent: 8 },
  ],
};

test("override: absent and explicit-null overrides are identical to the classic bill", () => {
  const plain = computeBill(KKR_CART);
  assert.equal(plain.serviceTotalPaisa, 39200);
  assert.equal(plain.taxTotalPaisa, 0);
  assert.equal(plain.grandTotalPaisa, 529200);
  assert.equal(plain.serviceCharges[0].ratePercent, 8);
  const nulled = computeBill({
    ...KKR_CART,
    servicePercentOverride: null,
    taxPercentOverride: null,
  });
  assert.deepEqual(nulled, plain);
});

test("override: service percent override re-prices the charge for this bill only", () => {
  const bill = computeBill({ ...KKR_CART, servicePercentOverride: 5 });
  // 5% of 490000 = 24500; grand = 490000 + 24500.
  assert.equal(bill.serviceTotalPaisa, 24500);
  assert.equal(bill.serviceCharges[0].ratePercent, 5);
  assert.equal(bill.grandTotalPaisa, 514500);
});

test("override: service percent override 0 waives the charge", () => {
  const bill = computeBill({ ...KKR_CART, servicePercentOverride: 0 });
  assert.equal(bill.serviceTotalPaisa, 0);
  assert.equal(bill.serviceCharges[0].ratePercent, 0);
  assert.equal(bill.grandTotalPaisa, 490000);
});

test("override: a fixed service charge is never re-priced by the percent override", () => {
  const bill = computeBill({
    lines: KKR_CART.lines,
    serviceCharges: [
      { name: "Service", chargeType: "fixed", valuePaisa: 1700 },
      { name: "Service Charge", chargeType: "percent", valuePercent: 8 },
    ],
    servicePercentOverride: 5,
  });
  assert.equal(bill.serviceCharges[0].amountPaisa, 1700);
  assert.equal(bill.serviceCharges[0].ratePercent, null);
  assert.equal(bill.serviceCharges[1].amountPaisa, 24500);
  assert.equal(bill.serviceTotalPaisa, 26200);
});

test("override: tax percent override replaces every line's rate (service stays taxable)", () => {
  const bill = computeBill({ ...KKR_CART, taxPercentOverride: 18 });
  // Tax base = subtotal + service = 490000 + 39200 = 529200; 18% = 95256.
  assert.equal(bill.taxTotalPaisa, 95256);
  assert.equal(bill.taxGroups.length, 1);
  assert.equal(bill.taxGroups[0].ratePercent, 18);
  assert.equal(bill.lines[0].taxRatePercent, 18);
  assert.equal(bill.grandTotalPaisa, 529200 + 95256);
});

test("override: tax percent override 0 zeroes a taxed bill", () => {
  const bill = computeBill({
    lines: [{ name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18 }],
    taxPercentOverride: 0,
  });
  assert.equal(bill.taxTotalPaisa, 0);
  assert.equal(bill.taxGroups[0].ratePercent, 0);
  assert.equal(bill.grandTotalPaisa, 38000);
});

test("override: tax override on an inclusive line changes the rate, never the mode", () => {
  // Rs 380 menu price, tax inside it. Profile rate 18 overridden to 10:
  // the price the customer pays is unchanged; the extracted tax is
  // 38000 - round_half_up(38000 * 100 / 110) = 38000 - 34545 = 3455.
  const bill = computeBill({
    lines: [
      { name: "Zinger Burger", qty: 1, basePricePaisa: 38000, taxRatePercent: 18, taxInclusive: true },
    ],
    taxPercentOverride: 10,
  });
  assert.equal(bill.grandTotalPaisa, 38000);
  assert.equal(bill.includedTaxPaisa, 3455);
  assert.equal(bill.taxTotalPaisa, 3455);
  assert.equal(bill.subtotalPaisa, 34545);
  assert.equal(bill.lines[0].taxInclusive, true);
  assert.equal(bill.lines[0].taxRatePercent, 10);
});

test("override: out-of-range percents are refused loudly", () => {
  assert.throws(() => computeBill({ ...KKR_CART, servicePercentOverride: 101 }), /between 0 and 100/);
  assert.throws(() => computeBill({ ...KKR_CART, taxPercentOverride: -1 }), /between 0 and 100/);
});
