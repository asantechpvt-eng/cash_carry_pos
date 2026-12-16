// Tests for lib/retail-schemes.ts (061, Wave 2 b4).
// Run: node --test lib/retail-schemes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  alignLineSchemeDiscounts,
  billReturnLineSavingPaisa,
  buildDefaultDiscountSchemeInput,
  defaultDiscountSchemeName,
  defaultDiscountUnitSavingPaisa,
  defaultDiscountValueFromPayload,
  defaultDiscountValueOf,
  evaluateSchemes,
  freeQtyFor,
  isSchemeActiveAt,
  netUnitPriceAfterDefaultDiscount,
  parseSchemeBody,
  parseVendorBenefitBody,
  resolveDefaultDiscountByProduct,
  resolveProductDefaultDiscountScheme,
  schemesForSlice,
  summarizeVendorBenefits,
  type RetailScheme,
  type SchemeBillLine,
} from "./retail-schemes.ts";

const NOW = new Date("2026-10-19T10:00:00Z");
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

function scheme(partial: Partial<RetailScheme>): RetailScheme {
  return {
    id: "s1",
    name: "Scheme",
    type: "percent_off",
    config: {},
    starts_at: null,
    ends_at: null,
    is_active: true,
    ...partial,
  };
}
function line(partial: Partial<SchemeBillLine>): SchemeBillLine {
  return {
    productId: P1,
    unitId: null,
    category: "Grocery",
    qty: 1,
    unitPricePaisa: 10000,
    lineTotalPaisa: 10000,
    ...partial,
  };
}

test("isSchemeActiveAt honours is_active and the window [starts, ends)", () => {
  assert.equal(isSchemeActiveAt(scheme({}), NOW), true);
  assert.equal(isSchemeActiveAt(scheme({ is_active: false }), NOW), false);
  assert.equal(isSchemeActiveAt(scheme({ starts_at: "2026-10-20T00:00:00Z" }), NOW), false);
  assert.equal(isSchemeActiveAt(scheme({ ends_at: "2026-10-19T10:00:00Z" }), NOW), false);
  assert.equal(isSchemeActiveAt(scheme({ starts_at: "2026-10-19T10:00:00Z" }), NOW), true);
});

test("freeQtyFor grants full sets only, capped at purchased qty", () => {
  assert.equal(freeQtyFor(2, 1, 5), 2);
  assert.equal(freeQtyFor(2, 1, 1), 0);
  assert.equal(freeQtyFor(1, 3, 2), 2); // capped: cannot free more than bought
  assert.equal(freeQtyFor(0, 1, 5), 0);
});

test("percent_off applies to matching product or category, floored to paisa", () => {
  const s = scheme({ type: "percent_off", config: { productId: P1, percent: 10 } });
  const ev = evaluateSchemes(
    [line({ lineTotalPaisa: 10005 }), line({ productId: P2, lineTotalPaisa: 5000 })],
    [s],
    NOW,
  );
  assert.equal(ev.lineDiscountsPaisa[0], 1000); // floor(10005*10/100)
  assert.equal(ev.lineDiscountsPaisa[1], 0);
  assert.equal(ev.totalDiscountPaisa, 1000);
  assert.equal(ev.applications.length, 1);
});

test("no stacking: the best single scheme wins per line", () => {
  const pct = scheme({ id: "a", type: "percent_off", config: { percent: 10 } });
  const flat = scheme({ id: "b", type: "flat_off", config: { amountPaisa: 2500 } });
  const ev = evaluateSchemes([line({})], [pct, flat], NOW);
  assert.equal(ev.lineDiscountsPaisa[0], 2500); // flat 2500 beats 10% of 10000
  assert.equal(ev.applications.length, 1);
  assert.equal(ev.applications[0].schemeId, "b");
});

test("flat_off is capped at the line total", () => {
  const flat = scheme({ type: "flat_off", config: { amountPaisa: 99999 } });
  const ev = evaluateSchemes([line({ lineTotalPaisa: 4000, unitPricePaisa: 4000 })], [flat], NOW);
  assert.equal(ev.lineDiscountsPaisa[0], 4000);
});

test("Default Discount flat amount is per item and scales with quantity (owner Dec 13)", () => {
  // Owner screenshot: AISA MUSTRED OIL 500ML Rs 300, qty 3, Disc
  // showed Rs 30 once (total Rs 870) — per item it is Rs 30 × 3
  // = Rs 90, total Rs 810.
  const ddFlat = scheme({
    type: "flat_off",
    config: { productId: P1, amountPaisa: 3000, defaultDiscount: true },
  });
  const at = (qty: number) =>
    evaluateSchemes(
      [line({ qty, unitPricePaisa: 30000, lineTotalPaisa: 30000 * qty })],
      [ddFlat],
      NOW,
    ).lineDiscountsPaisa[0];
  assert.equal(at(1), 3000);
  assert.equal(at(2), 6000);
  assert.equal(at(3), 9000);
  assert.equal(30000 * 3 - at(3), 81000); // Rs 810 net
  // Decimal quantity scales too, capped at the line total.
  assert.equal(at(2.5), 7500);
  const capped = scheme({
    type: "flat_off",
    config: { productId: P1, amountPaisa: 99999, defaultDiscount: true },
  });
  assert.equal(
    evaluateSchemes([line({ qty: 3, unitPricePaisa: 4000, lineTotalPaisa: 12000 })], [capped], NOW)
      .lineDiscountsPaisa[0],
    12000,
  );
  // A promotion flat_off (no marker) stays per line, as labelled.
  const promo = scheme({ type: "flat_off", config: { productId: P1, amountPaisa: 3000 } });
  assert.equal(
    evaluateSchemes([line({ qty: 3, unitPricePaisa: 30000, lineTotalPaisa: 90000 })], [promo], NOW)
      .lineDiscountsPaisa[0],
    3000,
  );
});

test("Default Discount divides by nested child factor (owner Dec 14)", () => {
  // Parent ACC KAJU 1KG Rs 2,800, Default Discount Rs 100.
  // Child 500G (factor 0.5, Rs 1,400) -> Rs 50 off; child 250G
  // (0.25) -> Rs 25; qty 2 of 500G -> Rs 100. Carton factor 12
  // scales up the same way.
  const dd = scheme({
    type: "flat_off",
    config: { productId: P1, amountPaisa: 10000, defaultDiscount: true },
  });
  const at = (qty: number, factorToBase: number, unitPricePaisa: number) =>
    evaluateSchemes(
      [line({ qty, factorToBase, unitPricePaisa, lineTotalPaisa: unitPricePaisa * qty })],
      [dd],
      NOW,
    ).lineDiscountsPaisa[0];
  assert.equal(at(1, 1, 280000), 10000);
  assert.equal(at(1, 0.5, 140000), 5000);
  assert.equal(at(1, 0.25, 90000), 2500);
  assert.equal(at(2, 0.5, 140000), 10000);
  assert.equal(at(1, 12, 3360000), 120000);
  // Unit saving / net price helpers divide identically.
  assert.equal(
    defaultDiscountUnitSavingPaisa(140000, { type: "flat_off", amountPaisa: 10000 }, 0.5),
    5000,
  );
  assert.equal(
    netUnitPriceAfterDefaultDiscount(140000, { type: "flat_off", amountPaisa: 10000 }, 0.5),
    135000,
  );
  // Percent is of the child price already — factor must not change it.
  assert.equal(
    defaultDiscountUnitSavingPaisa(140000, { type: "percent_off", percent: 10 }, 0.5),
    14000,
  );
});

test("buy_x_get_y produces free lines valued at the line price, no paisa discount", () => {
  const bxgy = scheme({ type: "buy_x_get_y", config: { productId: P1, buyQty: 2, getQty: 1 } });
  const ev = evaluateSchemes([line({ qty: 5, lineTotalPaisa: 50000 })], [bxgy], NOW);
  assert.equal(ev.freeLines.length, 1);
  assert.equal(ev.freeLines[0].qty, 2);
  assert.equal(ev.freeLines[0].valuePaisa, 20000);
  assert.equal(ev.totalDiscountPaisa, 0);
  assert.equal(ev.applications[0].freeValuePaisa, 20000);
});

test("bundle consumes complete sets and discounts per set", () => {
  const bundle = scheme({
    type: "bundle",
    config: { lines: [{ productId: P1, qty: 1 }, { productId: P2, qty: 2 }], discountPaisa: 1500 },
  });
  const ev = evaluateSchemes(
    [
      line({ qty: 2, lineTotalPaisa: 20000 }),
      line({ productId: P2, qty: 5, lineTotalPaisa: 25000, unitPricePaisa: 5000 }),
    ],
    [bundle],
    NOW,
  );
  assert.equal(ev.bundleDiscountPaisa, 3000); // 2 complete sets
  assert.equal(ev.totalDiscountPaisa, 3000);
});

test("bundle percent discount uses the set value at bill prices", () => {
  const bundle = scheme({
    type: "bundle",
    config: { lines: [{ productId: P1, qty: 2 }], discountPercent: 25 },
  });
  const ev = evaluateSchemes([line({ qty: 2, lineTotalPaisa: 20000 })], [bundle], NOW);
  assert.equal(ev.bundleDiscountPaisa, 5000);
});

test("inactive and out-of-window schemes do nothing", () => {
  const s = scheme({ type: "percent_off", config: { percent: 50 }, starts_at: "2027-01-01T00:00:00Z" });
  const ev = evaluateSchemes([line({})], [s], NOW);
  assert.equal(ev.totalDiscountPaisa, 0);
  assert.equal(ev.applications.length, 0);
});

test("parseSchemeBody validates per-type config", () => {
  assert.ok("scheme" in parseSchemeBody({ name: "Ten off", type: "percent_off", config: { percent: 10 } }));
  assert.ok("error" in parseSchemeBody({ name: "X", type: "percent_off", config: { percent: 0 } }));
  assert.ok("error" in parseSchemeBody({ name: "X", type: "buy_x_get_y", config: {} }));
  assert.ok("error" in parseSchemeBody({ name: "X", type: "bundle", config: { lines: [{ productId: P1, qty: 1 }] } }));
  assert.ok("scheme" in parseSchemeBody({ name: "B", type: "bundle", config: { lines: [{ productId: P1, qty: 1 }], discountPaisa: 500 } }));
  assert.ok("error" in parseSchemeBody({ name: "", type: "flat_off", config: { amountPaisa: 100 } }));
  assert.ok("error" in parseSchemeBody({ name: "X", type: "flat_off", config: { amountPaisa: 100 }, startsAt: "2026-10-20", endsAt: "2026-10-19" }));
});

// ---------------------------------------------------------------------------
// Product Default Discount (Dec 2) — resolution, value, input, aligner
// ---------------------------------------------------------------------------

const dd = (partial: Partial<RetailScheme>): RetailScheme =>
  scheme({ type: "flat_off", config: { productId: P1, amountPaisa: 500 }, ...partial });

test("resolveProductDefaultDiscountScheme: marked + active wins over a Promotion-page scheme", () => {
  const promo = dd({ id: "promo", name: "Pepsi 5 off" });
  const marked = dd({
    id: "marked",
    name: "Default discount — Pepsi",
    config: { productId: P1, amountPaisa: 700, defaultDiscount: true },
  });
  assert.equal(resolveProductDefaultDiscountScheme([promo, marked], P1)?.id, "marked");
  assert.equal(resolveProductDefaultDiscountScheme([marked, promo], P1)?.id, "marked");
});

test("resolveProductDefaultDiscountScheme: a Promotion-page flat/percent scheme is adopted (owner Dec 2 ~18:44)", () => {
  const promo = scheme({
    id: "promo",
    type: "percent_off",
    config: { productId: P1, percent: 10 },
  });
  assert.equal(resolveProductDefaultDiscountScheme([promo], P1)?.id, "promo");
  assert.deepEqual(defaultDiscountValueOf(promo), { type: "percent_off", percent: 10 });
});

test("resolveProductDefaultDiscountScheme: buy_x_get_y / bundle / other products never qualify", () => {
  const bxgy = scheme({ id: "b", type: "buy_x_get_y", config: { productId: P1, buyQty: 2, getQty: 1 } });
  const bundle = scheme({ id: "u", type: "bundle", config: { lines: [{ productId: P1, qty: 1 }], discountPaisa: 100 } });
  const other = dd({ id: "o", config: { productId: P2, amountPaisa: 500 } });
  const category = dd({ id: "c", config: { category: "Grocery", amountPaisa: 500 } });
  assert.equal(resolveProductDefaultDiscountScheme([bxgy, bundle, other, category], P1), null);
});

test("resolveDefaultDiscountByProduct: only ACTIVE resolutions are displayable (owner Dec 6)", () => {
  const marked = dd({
    id: "marked",
    config: { productId: P1, amountPaisa: 1000, defaultDiscount: true },
  });
  const inactive = dd({
    id: "inactive",
    is_active: false,
    config: { productId: P2, amountPaisa: 500, defaultDiscount: true },
  });
  const byProduct = resolveDefaultDiscountByProduct([marked, inactive]);
  assert.deepEqual(byProduct.get(P1), { type: "flat_off", amountPaisa: 1000 });
  // An inactive default discount does not apply at the counter,
  // so no screen may net it.
  assert.equal(byProduct.get(P2), undefined);
  assert.equal(byProduct.size, 1);
});

test("defaultDiscountUnitSavingPaisa / netUnitPriceAfterDefaultDiscount mirror the sale (owner Dec 6)", () => {
  // TAPAL JAR shape: Rs 450 price, Rs 10 flat → customer pays 440.
  assert.equal(defaultDiscountUnitSavingPaisa(45000, { type: "flat_off", amountPaisa: 1000 }), 1000);
  assert.equal(netUnitPriceAfterDefaultDiscount(45000, { type: "flat_off", amountPaisa: 1000 }), 44000);
  // Flat saving never exceeds the price.
  assert.equal(defaultDiscountUnitSavingPaisa(500, { type: "flat_off", amountPaisa: 1000 }), 500);
  assert.equal(netUnitPriceAfterDefaultDiscount(500, { type: "flat_off", amountPaisa: 1000 }), 0);
  // Percent floors like the engine.
  assert.equal(defaultDiscountUnitSavingPaisa(9999, { type: "percent_off", percent: 10 }), 999);
  assert.equal(netUnitPriceAfterDefaultDiscount(10000, { type: "percent_off", percent: 10 }), 9000);
  // No discount → price untouched.
  assert.equal(defaultDiscountUnitSavingPaisa(45000, null), 0);
  assert.equal(netUnitPriceAfterDefaultDiscount(45000, null), 45000);
});

test("billReturnLineSavingPaisa: a negative-qty return line carries the Default Discount (owner Dec 6 ~17:18)", () => {
  const flat10 = { type: "flat_off", amountPaisa: 1000 } as const;
  // The owner's screenshot: TAPAL JAR 200G Rs 450, Rs 10 off,
  // returned −1 → DISC 10, TOTAL −440 (refund = net paid).
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: -1, value: flat10 }),
    1000,
  );
  // Per-unit saving × returned quantity.
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: -2, value: flat10 }),
    2000,
  );
  // Percent saving floors per unit like the engine, then scales.
  assert.equal(
    billReturnLineSavingPaisa({
      unitPricePaisa: 10000,
      qty: -3,
      value: { type: "percent_off", percent: 10 },
    }),
    3000,
  );
  // Weighed quantity rounds to whole paisa.
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: -0.5, value: flat10 }),
    500,
  );
  // The saving never exceeds the returned gross (refund ≥ 0).
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 500, qty: -2, value: flat10 }),
    1000,
  );
  // Sale lines and zero qty never earn it here (evaluateSchemes
  // owns positive lines).
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: 1, value: flat10 }),
    0,
  );
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: 0, value: flat10 }),
    0,
  );
  // No Default Discount → no saving.
  assert.equal(
    billReturnLineSavingPaisa({ unitPricePaisa: 45000, qty: -1, value: null }),
    0,
  );
});

test("defaultDiscountValueFromPayload reads the products-payload shape defensively", () => {
  assert.deepEqual(
    defaultDiscountValueFromPayload({ type: "flat_off", amount_paisa: 1000 }),
    { type: "flat_off", amountPaisa: 1000 },
  );
  assert.deepEqual(
    defaultDiscountValueFromPayload({ type: "percent_off", percent: 5 }),
    { type: "percent_off", percent: 5 },
  );
  assert.equal(defaultDiscountValueFromPayload(null), null);
  assert.equal(defaultDiscountValueFromPayload(undefined), null);
  assert.equal(defaultDiscountValueFromPayload({ type: "flat_off", amount_paisa: 0 }), null);
  assert.equal(defaultDiscountValueFromPayload({ type: "percent_off", percent: 0 }), null);
  assert.equal(defaultDiscountValueFromPayload({ type: "buy_x_get_y" } as never), null);
});

test("resolveProductDefaultDiscountScheme: inactive tiers and oldest-first tiebreak", () => {
  const inactiveMarked = dd({
    id: "im",
    is_active: false,
    config: { productId: P1, amountPaisa: 500, defaultDiscount: true },
  });
  const activePromo = dd({ id: "ap", created_at: "2026-12-01T00:00:00Z" });
  // Active (tier 2) beats inactive marked (tier 3) — the field must
  // show what actually applies at the counter.
  assert.equal(resolveProductDefaultDiscountScheme([inactiveMarked, activePromo], P1)?.id, "ap");
  // Only inactive schemes: the marked one is the write target.
  const inactivePromo = dd({ id: "ip", is_active: false });
  assert.equal(resolveProductDefaultDiscountScheme([inactivePromo, inactiveMarked], P1)?.id, "im");
  // Oldest wins inside a tier.
  const older = dd({ id: "old", created_at: "2026-11-01T00:00:00Z" });
  const newer = dd({ id: "new", created_at: "2026-12-01T00:00:00Z" });
  assert.equal(resolveProductDefaultDiscountScheme([newer, older], P1)?.id, "old");
});

test("defaultDiscountValueOf reads flat / percent, null otherwise", () => {
  assert.deepEqual(defaultDiscountValueOf(dd({})), { type: "flat_off", amountPaisa: 500 });
  assert.deepEqual(
    defaultDiscountValueOf(scheme({ type: "percent_off", config: { percent: 12.5 } })),
    { type: "percent_off", percent: 12.5 },
  );
  assert.equal(defaultDiscountValueOf(scheme({ type: "buy_x_get_y", config: { buyQty: 2, getQty: 1 } })), null);
  assert.equal(defaultDiscountValueOf(dd({ config: { productId: P1, amountPaisa: 0 } })), null);
  assert.equal(defaultDiscountValueOf(scheme({ type: "percent_off", config: { percent: 101 } })), null);
});

test("buildDefaultDiscountSchemeInput: marked, scoped, standing (no window)", () => {
  const flat = buildDefaultDiscountSchemeInput(P1, "Pepsi 500ml", { type: "flat_off", amountPaisa: 500 });
  assert.equal(flat.name, "Default discount — Pepsi 500ml");
  assert.equal(flat.type, "flat_off");
  assert.deepEqual(flat.config, { productId: P1, amountPaisa: 500, defaultDiscount: true });
  assert.equal(flat.starts_at, null);
  assert.equal(flat.ends_at, null);
  assert.equal(flat.is_active, true);
  const pct = buildDefaultDiscountSchemeInput(P1, "Pepsi 500ml", { type: "percent_off", percent: 10 });
  assert.deepEqual(pct.config, { productId: P1, percent: 10, defaultDiscount: true });
  // Name caps at 120 chars (parseSchemeBody's limit).
  assert.equal(defaultDiscountSchemeName("X".repeat(200)).length, 120);
});

test("parseSchemeBody round-trips the defaultDiscount marker, rejects non-booleans", () => {
  const ok = parseSchemeBody({
    name: "Default discount — Pepsi",
    type: "flat_off",
    config: { productId: P1, amountPaisa: 500, defaultDiscount: true },
  });
  assert.ok("scheme" in ok);
  assert.equal(ok.scheme.config?.defaultDiscount, true);
  assert.ok(
    "error" in
      parseSchemeBody({
        name: "X",
        type: "flat_off",
        config: { amountPaisa: 500, defaultDiscount: "yes" },
      }),
  );
});

test("owner's example: Rs 70 item, Rs 5 default discount → Rs 65 on the bill", () => {
  const s = buildDefaultDiscountSchemeInput(P1, "Item", { type: "flat_off", amountPaisa: 500 });
  const schemeRow: RetailScheme = { id: "dd1", ...s };
  const ev = evaluateSchemes([line({ unitPricePaisa: 7000, lineTotalPaisa: 7000 })], [schemeRow], NOW);
  assert.deepEqual(ev.lineDiscountsPaisa, [500]);
  assert.equal(ev.totalDiscountPaisa, 500);
  assert.equal(7000 - ev.totalDiscountPaisa, 6500); // Rs 65.00 payable
  assert.equal(ev.applications[0].schemeName, "Default discount — Item");
});

test("alignLineSchemeDiscounts maps the filtered evaluation back to bill lines", () => {
  const lines = [
    { notForDiscount: false },
    { notForDiscount: true },
    { notForDiscount: false },
  ];
  const ev = evaluateSchemes(
    [line({}), line({ productId: P2 })],
    [dd({})],
    NOW,
  );
  // P1 line gets 500; the Not-For-Discount line is skipped; P2 no match.
  assert.deepEqual(alignLineSchemeDiscounts(lines, ev, ev.totalDiscountPaisa), [500, 0, 0]);
  assert.deepEqual(alignLineSchemeDiscounts(lines, null, 0), [0, 0, 0]);
});

test("alignLineSchemeDiscounts clamps to what actually applied (bundle first)", () => {
  const lines = [{ notForDiscount: false }, { notForDiscount: false }];
  const ev = {
    lineDiscountsPaisa: [800, 800],
    lineSchemeNames: [null, null],
    bundleDiscountPaisa: 400,
    totalDiscountPaisa: 2000,
    freeLines: [],
    applications: [],
  };
  // Applied 1000: bundle takes 400, lines share the remaining 600 in order.
  assert.deepEqual(alignLineSchemeDiscounts(lines, ev, 1000), [600, 0]);
  // No clamp bite: figures are the evaluation's.
  assert.deepEqual(alignLineSchemeDiscounts(lines, ev, 2000), [800, 800]);
});

test("vendor benefit parsing + supplier totals", () => {
  const ok = parseVendorBenefitBody({ grnId: "33333333-3333-4333-8333-333333333333", benefitType: "rebate_due", amountPaisa: 5000, description: "Q4 rebate" });
  assert.ok("benefit" in ok);
  assert.ok("error" in parseVendorBenefitBody({ grnId: "nope", benefitType: "rebate_due" }));
  assert.ok("error" in parseVendorBenefitBody({ grnId: "33333333-3333-4333-8333-333333333333", benefitType: "gift" }));
  const totals = summarizeVendorBenefits([
    { supplier_name: "Ali Traders", benefit_type: "discount", amount_paisa: 2000, qty: null },
    { supplier_name: "Ali Traders", benefit_type: "rebate_due", amount_paisa: 5000, qty: null },
    { supplier_name: "Ali Traders", benefit_type: "free_qty", amount_paisa: 0, qty: 12 },
    { supplier_name: "Bilal Bros", benefit_type: "rebate_due", amount_paisa: 700, qty: null },
  ]);
  assert.equal(totals.length, 2);
  assert.equal(totals[0].supplier_name, "Ali Traders");
  assert.equal(totals[0].discount_paisa, 2000);
  assert.equal(totals[0].rebate_due_paisa, 5000);
  assert.equal(totals[0].free_qty, 12);
});

test("schemesForSlice: only slice-relevant schemes ship (speed-46810)", () => {
  const mine = dd({ id: "mine", config: { productId: P1, amountPaisa: 100, defaultDiscount: true } });
  const other = dd({ id: "other", config: { productId: P2, amountPaisa: 100, defaultDiscount: true } });
  const cat = dd({ id: "cat", config: { category: "Grocery", amountPaisa: 100 } });
  const catOther = dd({ id: "cat2", config: { category: "Toys", amountPaisa: 100 } });
  const bundleHit = scheme({ id: "b1", type: "bundle", config: { lines: [{ productId: P1, qty: 1 }], discountPaisa: 100 } });
  const bundleMiss = scheme({ id: "b2", type: "bundle", config: { lines: [{ productId: P2, qty: 1 }], discountPaisa: 100 } });
  const billLevel = dd({ id: "bill", config: { percent: 5 } });
  const out = schemesForSlice(
    [mine, other, cat, catOther, bundleHit, bundleMiss, billLevel],
    new Set([P1]),
    new Set(["Grocery"]),
  ).map((x) => x.id);
  assert.deepEqual(out, ["mine", "cat", "b1", "bill"]);
});

test("resolveDefaultDiscountByProduct: tier + oldest tiebreak at scale shape (speed-46810)", () => {
  const older = dd({ id: "z-older", created_at: "2026-01-01T00:00:00Z", config: { productId: P1, amountPaisa: 100, defaultDiscount: true } });
  const newer = dd({ id: "a-newer", created_at: "2026-02-01T00:00:00Z", config: { productId: P1, amountPaisa: 200, defaultDiscount: true } });
  const unmarked = dd({ id: "u", created_at: "2025-01-01T00:00:00Z", config: { productId: P1, amountPaisa: 300 } });
  const byProduct = resolveDefaultDiscountByProduct([newer, unmarked, older]);
  assert.deepEqual(byProduct.get(P1), { type: "flat_off", amountPaisa: 100 });
});

// ---------------------------------------------------------------------------
// Discount engine (Dec 9, owner "han bna do" — Nimbus copy 2/5):
// category Buy X Get Y (pooled, cheapest free), Happy Hours
// (Asia/Karachi days + window), branch scope, interaction rules.
// ---------------------------------------------------------------------------

const P3 = "33333333-3333-4333-8333-333333333333";
const BR1 = "44444444-4444-4444-8444-444444444444";
const BR2 = "55555555-5555-4555-8555-555555555555";

test("buy 2 get 1 same item: pay 2 take 3; qty drop below 2 removes the free unit", () => {
  const bxgy = scheme({ type: "buy_x_get_y", config: { productId: P1, buyQty: 2, getQty: 1 } });
  const two = evaluateSchemes([line({ qty: 2, lineTotalPaisa: 20000 })], [bxgy], NOW);
  assert.equal(two.freeLines.length, 1);
  assert.equal(two.freeLines[0].qty, 1);
  assert.equal(two.freeLines[0].valuePaisa, 10000);
  assert.equal(two.totalDiscountPaisa, 0); // free units, not paisa off
  const three = evaluateSchemes([line({ qty: 3, lineTotalPaisa: 30000 })], [bxgy], NOW);
  assert.equal(three.freeLines[0].qty, 1); // next free at 4 paid
  const one = evaluateSchemes([line({ qty: 1 })], [bxgy], NOW);
  assert.equal(one.freeLines.length, 0);
  assert.equal(one.applications.length, 0);
});

test("category Buy X Get Y pools quantities and frees the cheapest item", () => {
  const cat = scheme({
    id: "catbx",
    name: "Cold Drinks B2G1",
    type: "buy_x_get_y",
    config: { category: "Cold Drinks", buyQty: 2, getQty: 1 },
  });
  // 1 x Rs 150 + 1 x Rs 80 in the category = buy 2, cheapest (Rs 80) free extra.
  const ev = evaluateSchemes(
    [
      line({ productId: P1, category: "Cold Drinks", qty: 1, unitPricePaisa: 15000, lineTotalPaisa: 15000 }),
      line({ productId: P2, category: "Cold Drinks", qty: 1, unitPricePaisa: 8000, lineTotalPaisa: 8000 }),
      line({ productId: P3, category: "Grocery", qty: 5, unitPricePaisa: 5000, lineTotalPaisa: 25000 }),
    ],
    [cat],
    NOW,
  );
  assert.equal(ev.freeLines.length, 1);
  assert.equal(ev.freeLines[0].productId, P2);
  assert.equal(ev.freeLines[0].qty, 1);
  assert.equal(ev.freeLines[0].valuePaisa, 8000);
  assert.equal(ev.freeLines[0].schemeName, "Cold Drinks B2G1");
  assert.equal(ev.applications[0].freeValuePaisa, 8000);
  // Below threshold: only 1 in the category -> nothing.
  const under = evaluateSchemes(
    [line({ productId: P1, category: "Cold Drinks", qty: 1, unitPricePaisa: 15000, lineTotalPaisa: 15000 })],
    [cat],
    NOW,
  );
  assert.equal(under.freeLines.length, 0);
});

test("category Buy X Get Y is skipped when per-line discounts are worth more (best for customer)", () => {
  const cat = scheme({
    id: "catbx",
    type: "buy_x_get_y",
    config: { category: "Cold Drinks", buyQty: 2, getQty: 1 },
  });
  // Both items carry a 50% Default Discount: 2 x Rs 100 saves
  // Rs 100 as discount, more than the Rs 100 free unit is worth
  // (tie keeps the cash discount); at 60% it clearly wins.
  const dd50 = scheme({ id: "dd", type: "percent_off", config: { category: "Cold Drinks", percent: 50 } });
  const ev = evaluateSchemes(
    [line({ category: "Cold Drinks", qty: 2, lineTotalPaisa: 20000 })],
    [cat, dd50],
    NOW,
  );
  assert.equal(ev.freeLines.length, 0);
  assert.equal(ev.lineDiscountsPaisa[0], 10000);
  // A small 5% default loses to the free unit: free applies and
  // the bought quantity earns no second scheme (no stacking).
  const dd5 = scheme({ id: "dd", type: "percent_off", config: { category: "Cold Drinks", percent: 5 } });
  const ev2 = evaluateSchemes(
    [line({ category: "Cold Drinks", qty: 2, lineTotalPaisa: 20000 })],
    [cat, dd5],
    NOW,
  );
  assert.equal(ev2.freeLines.length, 1);
  assert.equal(ev2.lineDiscountsPaisa[0], 0);
  // Leftover quantity above the bought set still earns its discount:
  // qty 3, buy 2 get 1 -> 1 free + 5% on the leftover 1 x Rs 100.
  const ev3 = evaluateSchemes(
    [line({ category: "Cold Drinks", qty: 3, lineTotalPaisa: 30000 })],
    [cat, dd5],
    NOW,
  );
  assert.equal(ev3.freeLines[0].qty, 1);
  assert.equal(ev3.lineDiscountsPaisa[0], 500);
});

test("product Buy X Get Y vs Default Discount: biggest saving wins, never both", () => {
  const bxgy = scheme({ id: "bx", type: "buy_x_get_y", config: { productId: P1, buyQty: 2, getQty: 1 } });
  // Rs 100 item x2: free unit worth Rs 100 beats 10% (Rs 20).
  const pct10 = scheme({ id: "dd", type: "percent_off", config: { productId: P1, percent: 10 } });
  const ev = evaluateSchemes([line({ qty: 2, lineTotalPaisa: 20000 })], [bxgy, pct10], NOW);
  assert.equal(ev.freeLines.length, 1);
  assert.equal(ev.lineDiscountsPaisa[0], 0);
  assert.equal(ev.lineSchemeNames[0], "Scheme");
  // 60% default (Rs 120) beats the free unit (Rs 100).
  const pct60 = scheme({ id: "dd", type: "percent_off", config: { productId: P1, percent: 60 } });
  const ev2 = evaluateSchemes([line({ qty: 2, lineTotalPaisa: 20000 })], [bxgy, pct60], NOW);
  assert.equal(ev2.freeLines.length, 0);
  assert.equal(ev2.lineDiscountsPaisa[0], 12000);
});

// Fri 2026-12-11 17:00 PKT = 12:00Z; 15:00 PKT = 10:00Z.
const FRI_5PM_PKT = new Date("2026-12-11T12:00:00Z");
const FRI_3PM_PKT = new Date("2026-12-11T10:00:00Z");
const SAT_5PM_PKT = new Date("2026-12-12T12:00:00Z");

test("Happy Hours applies only inside its Karachi days + window", () => {
  const hh = scheme({
    id: "hh",
    name: "Friday Happy Hours",
    type: "happy_hours",
    config: { category: "Cold Drinks", percent: 20, happyDays: [5], happyFrom: "16:00", happyTo: "19:00" },
  });
  const bill = [line({ category: "Cold Drinks", qty: 2, lineTotalPaisa: 20000 })];
  assert.equal(evaluateSchemes(bill, [hh], FRI_5PM_PKT).lineDiscountsPaisa[0], 4000);
  assert.equal(evaluateSchemes(bill, [hh], FRI_3PM_PKT).lineDiscountsPaisa[0], 0);
  assert.equal(evaluateSchemes(bill, [hh], SAT_5PM_PKT).lineDiscountsPaisa[0], 0);
  // Window end is exclusive: 19:00 PKT sharp = no discount.
  assert.equal(
    evaluateSchemes(bill, [hh], new Date("2026-12-11T14:00:00Z")).lineDiscountsPaisa[0],
    0,
  );
  // Flat Happy Hours on the whole bill: Rs 50 off each item line.
  const hhFlat = scheme({
    id: "hh2",
    type: "happy_hours",
    config: { amountPaisa: 5000, happyDays: [5], happyFrom: "16:00", happyTo: "19:00" },
  });
  const ev = evaluateSchemes(
    [line({ lineTotalPaisa: 20000 }), line({ productId: P2, lineTotalPaisa: 3000, unitPricePaisa: 3000 })],
    [hhFlat],
    FRI_5PM_PKT,
  );
  assert.deepEqual(ev.lineDiscountsPaisa, [5000, 3000]); // capped at line total
});

test("Happy Hours overnight window runs past midnight", () => {
  const hh = scheme({
    type: "happy_hours",
    config: { percent: 10, happyDays: [5], happyFrom: "22:00", happyTo: "02:00" },
  });
  // Fri 23:00 PKT and Sat 01:00 PKT are inside; Sat 23:00 is not.
  assert.equal(isSchemeActiveAt(hh, new Date("2026-12-11T18:00:00Z")), true);
  assert.equal(isSchemeActiveAt(hh, new Date("2026-12-11T20:00:00Z")), true);
  assert.equal(isSchemeActiveAt(hh, new Date("2026-12-12T18:00:00Z")), false);
});

test("Happy Hours vs Default Discount: best single wins per line", () => {
  const hh = scheme({
    id: "hh",
    type: "happy_hours",
    config: { productId: P1, percent: 20, happyDays: [5], happyFrom: "16:00", happyTo: "19:00" },
  });
  const pct10 = scheme({ id: "dd", type: "percent_off", config: { productId: P1, percent: 10 } });
  const ev = evaluateSchemes([line({ qty: 1 })], [hh, pct10], FRI_5PM_PKT);
  assert.equal(ev.lineDiscountsPaisa[0], 2000); // 20% happy beats 10% default
  const evOut = evaluateSchemes([line({ qty: 1 })], [hh, pct10], FRI_3PM_PKT);
  assert.equal(evOut.lineDiscountsPaisa[0], 1000); // outside: default only
});

test("branch-scoped scheme applies only on its branch (fail closed)", () => {
  const scoped = scheme({
    type: "percent_off",
    config: { productId: P1, percent: 10, branchId: BR1 },
  });
  assert.equal(evaluateSchemes([line({})], [scoped], NOW, { branchId: BR1 }).totalDiscountPaisa, 1000);
  assert.equal(evaluateSchemes([line({})], [scoped], NOW, { branchId: BR2 }).totalDiscountPaisa, 0);
  assert.equal(evaluateSchemes([line({})], [scoped], NOW).totalDiscountPaisa, 0);
  assert.equal(evaluateSchemes([line({})], [scoped], NOW, { branchId: null }).totalDiscountPaisa, 0);
});

test("parseSchemeBody validates Happy Hours, category Buy X Get Y and branch scope", () => {
  assert.ok("scheme" in parseSchemeBody({
    name: "HH", type: "happy_hours",
    config: { percent: 20, happyDays: [5, 6], happyFrom: "16:00", happyTo: "19:00", branchId: BR1 },
  }));
  assert.ok("error" in parseSchemeBody({
    name: "HH", type: "happy_hours",
    config: { percent: 20, amountPaisa: 500, happyDays: [5], happyFrom: "16:00", happyTo: "19:00" },
  }));
  assert.ok("error" in parseSchemeBody({
    name: "HH", type: "happy_hours",
    config: { percent: 20, happyDays: [], happyFrom: "16:00", happyTo: "19:00" },
  }));
  assert.ok("error" in parseSchemeBody({
    name: "HH", type: "happy_hours",
    config: { percent: 20, happyDays: [5], happyFrom: "16:00", happyTo: "16:00" },
  }));
  assert.ok("scheme" in parseSchemeBody({
    name: "B2G1", type: "buy_x_get_y",
    config: { category: "Cold Drinks", buyQty: 2, getQty: 1 },
  }));
  assert.ok("error" in parseSchemeBody({
    name: "B2G1", type: "buy_x_get_y",
    config: { productId: P1, category: "Cold Drinks", buyQty: 2, getQty: 1 },
  }));
  assert.ok("error" in parseSchemeBody({
    name: "X", type: "percent_off", config: { percent: 10, branchId: "not-a-uuid" },
  }));
});

test("wholesale bill: Default Discount never applies, promotions still do (owner Dec 15)", () => {
  const ddFlat = scheme({
    type: "flat_off",
    config: { productId: P1, amountPaisa: 3000, defaultDiscount: true },
  });
  const ddPct = scheme({
    type: "percent_off",
    config: { productId: P1, percent: 10, defaultDiscount: true },
  });
  const promo = scheme({ type: "flat_off", config: { productId: P1, amountPaisa: 2000 } });
  const bill = [line({ qty: 3, unitPricePaisa: 25000, lineTotalPaisa: 75000 })];
  // Retail: default discount Rs 30 x 3 = Rs 90.
  assert.equal(evaluateSchemes(bill, [ddFlat], NOW, { rateType: "retail" }).totalDiscountPaisa, 9000);
  // Wholesale typed price already reduced: zero default discount.
  assert.equal(evaluateSchemes(bill, [ddFlat], NOW, { rateType: "wholesale" }).totalDiscountPaisa, 0);
  assert.equal(evaluateSchemes(bill, [ddPct], NOW, { rateType: "wholesale" }).totalDiscountPaisa, 0);
  // A real promotion still applies on wholesale.
  assert.equal(evaluateSchemes(bill, [ddFlat, promo], NOW, { rateType: "wholesale" }).totalDiscountPaisa, 2000);
  // No rateType = retail behaviour, unchanged.
  assert.equal(evaluateSchemes(bill, [ddFlat], NOW).totalDiscountPaisa, 9000);
});

test("mixed bill: wholesale line keeps mode, retail add discount sirf retail line par (owner Dec 16)", () => {
  // Wholesale typed Rs 800 (Default Discount Rs 100/item), phir
  // F7 retail Rs 1,000 (Default Discount Rs 100): total discount
  // sirf Rs 100, net Rs 1,700 exact — pehli line par discount nahi.
  const ddW = scheme({ id: "ddw", type: "flat_off", config: { productId: P1, amountPaisa: 10000, defaultDiscount: true } });
  const ddR = scheme({ id: "ddr", type: "flat_off", config: { productId: P2, amountPaisa: 10000, defaultDiscount: true } });
  const bill = [
    line({ productId: P1, unitPricePaisa: 80000, lineTotalPaisa: 80000, rateType: "wholesale" }),
    line({ productId: P2, unitPricePaisa: 100000, lineTotalPaisa: 100000, rateType: "retail" }),
  ];
  for (const rateType of ["retail", "wholesale"] as const) {
    const ev = evaluateSchemes(bill, [ddW, ddR], NOW, { rateType });
    assert.deepEqual(ev.lineDiscountsPaisa, [0, 10000]);
    assert.equal(ev.totalDiscountPaisa, 10000);
    assert.equal(180000 - ev.totalDiscountPaisa, 170000);
  }
  // Promotion wholesale line par phir bhi lagti hai.
  const promo = scheme({ id: "promo", type: "flat_off", config: { productId: P1, amountPaisa: 5000 } });
  const ev2 = evaluateSchemes(bill, [ddW, ddR, promo], NOW, { rateType: "retail" });
  assert.deepEqual(ev2.lineDiscountsPaisa, [5000, 10000]);
});
