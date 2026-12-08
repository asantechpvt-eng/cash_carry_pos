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
  assert.equal(defaultDiscountValueFromPayload({ type: "buy_x_get_y" }), null);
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
